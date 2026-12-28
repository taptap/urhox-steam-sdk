-- UrhoX Steamworks
-- Copyright (c) TapTap.
-- SPDX-License-Identifier: MIT

local Steam = require("urhox-steamworks")
local g = require("steamworks.generated")
local ffi, id = FFI, "18446744073709551615"
local startup, pendingEvent = false, false
local frame, releases, closes, queries = 0, 0, 0, 0
local files = {}

local function throws(expected, fn)
    local ok, err = pcall(fn)
    assert(not ok and tostring(err):find(expected, 1, true), "Expected " .. expected .. ", got " .. tostring(err))
end

-- Keep real NativeFFI buffers and substitute only the DLL's methods.
local calls = {
    SteamAPI_Init = function() return startup end,
    SteamAPI_Shutdown = function() closes = closes + 1 end,
    SteamAPI_GetHSteamPipe = function() return 5 end,
    SteamAPI_ManualDispatch_Init = function() end,
    SteamAPI_ManualDispatch_RunFrame = function() frame = frame + 1 end,
    SteamAPI_ManualDispatch_GetNextCallback = function(_, msg)
        if not pendingEvent then return false end
        msg:Write("i32", 4, 1101)
        msg:Write("i32", 16, 24)
        pendingEvent = false
        return true
    end,
    SteamAPI_ManualDispatch_FreeLastCallback = function() releases = releases + 1 end,
    SteamAPI_ISteamUtils_GetAppID = function() return 480 end,
    SteamAPI_ISteamUser_GetSteamID = function() return id end,
    SteamAPI_ISteamUtils_IsAPICallCompleted = function(_, h, flag)
        if h == "4" then flag:Write("bool", 0, true) end
        return h == "2" or (h == "1" and frame > 1) or h == "4"
    end,
    SteamAPI_ISteamUtils_GetAPICallFailureReason = function() return 3 end,
    SteamAPI_ManualDispatch_GetAPICallResult = function(pipe, h, b, size, callback)
        assert(pipe == 5 and callback == 1107 and size == 8)
        b:Write("u8", 0, 1)
        b:Write("i32", 4, tonumber(h))
        return true
    end,
    SteamAPI_ISteamUserStats_GetAchievement = function(_, name, b)
        b:Write("bool", 0, false)
        return name == "locked"
    end,
    SteamAPI_ISteamRemoteStorage_FileExists = function(_, name) return files[name] ~= nil end,
    SteamAPI_ISteamRemoteStorage_GetFileSize = function(_, name) return #files[name] end,
    SteamAPI_ISteamRemoteStorage_FileWrite = function(_, name, b, n)
        files[name] = Steam.memory.bytes(b, n)
        return true
    end,
    SteamAPI_ISteamRemoteStorage_FileRead = function(_, name, b, n)
        Steam.memory.write(b, files[name])
        return name == "partial" and n - 1 or n
    end,
    SteamAPI_ISteamUGC_CreateQueryUGCDetailsRequest = function(_, b, n)
        assert(n == 1 and b:Read("u64", 0) == id)
        return "9"
    end,
    SteamAPI_ISteamUGC_SendQueryUGCRequest = function() return "10" end,
    SteamAPI_ISteamUGC_ReleaseQueryUGCRequest = function(_, h)
        assert(h == "9")
        queries = queries + 1
    end,
    SteamAPI_ISteamInventory_GetResultItems = function(_, h, b, n)
        if not b then n:Write("u32", 0, 2)
        else
            assert(n:Read("u32", 0) == 2)
            b:Write("u64", 16, id)
            b:Write("u16", 28, 65535)
        end
        return true
    end
}
local function run()
    assert(not Steam.isInitialized())
    throws("not initialized", Steam.user.getSteamID)
    Steam.memory.using(24, function(b)
        b:Write("u64", 12, id)
        assert(Steam.memory.decode("UserStatsReceived_t", b).m_steamIDUser == id)
        Steam.memory.write(b, "%中\0")
        assert(Steam.memory.text(b, 0, 5) == "%中")
    end)
    for _, getters in pairs(g.accessors) do
        for _, key in pairs(getters) do calls[key] = function() return {} end end
    end
    local function bind(_, name) return assert(calls[name], "Unexpected binding " .. name) end
    FFI = { alloc = ffi.alloc, load = function() return { Bind = bind } end }
    assert(not Steam.init())
    startup = true
    throws("mismatch", function() Steam.init({appId = 123}) end)
    assert(not Steam.isInitialized() and closes == 1)
    assert(Steam.init({appId = 480}))
    throws("already", Steam.init)
    throws("elapsed", function() Steam.update(-1) end)
    throws("adapter", function() Steam.input.motion("1") end)
    throws("mode", Steam.raw.ISteamGameServer.BLoggedOn)
    assert(Steam.achievements.get("locked") == false and Steam.achievements.get("missing") == nil)
    assert(Steam.cloud.read("missing") == nil and Steam.cloud.write("empty", "") and Steam.cloud.read("empty") == "")
    local bytes = "\0\255\0\1"
    assert(Steam.cloud.write("save", bytes) and Steam.cloud.read("save") == bytes)
    Steam.cloud.write("partial", bytes)
    throws("Incomplete", function() Steam.cloud.read("partial") end)
    local item = Steam.inventory.items(33)[2]
    assert(item.m_itemId == id and item.m_unQuantity == 65535)
    local order, errors = {}, 0
    local function wait(h, expected, t)
        Steam.awaitCall(h, "NumberOfCurrentPlayers_t", function(r, err)
            if expected then
                assert(not r and err:find(expected, 1, true))
                errors = errors + 1
            else
                assert(r, err)
                order[#order + 1] = r.m_cPlayers
            end
        end, t)
    end
    wait(1)
    wait("2")
    wait(0, "Invalid")
    throws("Duplicate", function() wait(2) end)
    wait(3, "timed out", 0.5)
    wait(4, "I/O failure")
    local off = Steam.on("UserStatsReceived_t", function(e)
        assert(not e.data and releases == 1)
        throws("Recursive", function() Steam.update(0) end)
        throws("outside update", Steam.shutdown)
        error("listener error")
    end)
    pendingEvent = true
    throws("listener error", function() Steam.update(0.25) end)
    off()
    pendingEvent = true
    Steam.update(0.25)
    assert(table.concat(order, ",") == "2,1" and releases == 2 and errors == 3)
    local cancelled = false
    Steam.ugc.queryDetails({id}, function(data, reason)
        assert(not data and reason:find("shut down", 1, true))
        cancelled = true
    end)
    local getter = Steam.user.getSteamID
    Steam.shutdown()
    Steam.shutdown()
    assert(cancelled and queries == 1 and closes == 2)
    assert(Steam.init() and getter() == id)
    Steam.shutdown()
end

function Start()
    local ok, reason = pcall(run)
    FFI = ffi
    assert(ok, reason)
    log:Write(LOG_INFO, "SDK_TEST PASS")
end
function Stop() end
