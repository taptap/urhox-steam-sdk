-- UrhoX Steamworks
-- Copyright (c) TapTap.
-- SPDX-License-Identifier: MIT

local Steam = require("urhox-steamworks")
local stats, board, players, achievement, event, copied = false, false, false, false, false, false
local left, right, loopback = nil, nil, false
local net, packet = Steam.networking, "\0\84\255\0\1"
local function checkBindings()
    local g = require("steamworks.generated")
    local sdk = FFI.load("steam_api64")
    local adapter = WITH_BRIDGE and FFI.load("urhox_steam")
    local total = 0
    for cls, methods in pairs(g.methods) do
        local getters = g.accessors[cls]
        for _, getter in pairs(getters) do sdk:Bind(getter, { returns = "ptr", args = {} }) end
        for name, sig in pairs(methods) do
            local key = "SteamAPI_" .. cls .. "_" .. name
            if adapter or not g.bridge[key] then
                local lib = g.bridge[key] and adapter or sdk
                local args = { table.unpack(sig, 2) }
                if next(getters) then table.insert(args, 1, "ptr") end
                lib:Bind(g.bridge[key] and "UX_" .. key or key, { returns = sig[1], args = args })
                total = total + 1
            end
        end
    end
    assert(total == (WITH_BRIDGE and 991 or 981))
    log:Write(LOG_INFO, "SDK_TEST bound " .. total .. " signatures")
end
local function info(s) log:Write(LOG_INFO, "SDK_TEST " .. s) end

function Start()
    assert(Steam.init({appId = 480, bridge = WITH_BRIDGE}))
    checkBindings()
    if WITH_BRIDGE then
        Steam.memory.using(4, function(a)
            Steam.memory.using(4, function(b)
                assert(net.sockets.CreateSocketPair(a, b, false, nil, nil))
                left, right = a:Read("u32", 0), b:Read("u32", 0)
            end)
        end)
        assert(net.sendConnection(left, packet) == 1)
        net.sockets.FlushMessagesOnConnection(left)
    end
    local id = Steam.user.getSteamID()
    assert(Steam.user.isLoggedOn() and #id >= 17 and Steam.friends.getPersonaName() ~= "" and Steam.friends.getFriendCount() >= 0)
    assert(Steam.appId() == 480 and Steam.apps.isSubscribed() and Steam.apps.language())
    assert(type(Steam.apps.listDlc()) == "table" and type(Steam.cloud.isEnabledForApp()) == "boolean")
    assert(type(Steam.ugc.subscribedItems()) == "table" and type(Steam.overlay.isEnabled()) == "boolean")
    info("signed in, identity and friend count valid")
    Steam.on("UserStatsReceived_t", function(e)
        event = true
        if e.data and e.data.m_steamIDUser == id and e.data.m_eResult == 1 then copied = true end
    end)
    assert(Steam.stats.requestCurrent())
    Steam.stats.request(function(r, err)
        assert(r, err)
        stats = r.m_nGameID == "480" and r.m_eResult == 1 and r.m_steamIDUser == id
    end)
    Steam.leaderboards.find("Feet Traveled", function(r, err)
        assert(r and r.name == "Feet Traveled", err or "Leaderboard not found")
        Steam.leaderboards.download(r.handle, 1, 3, function(entries, problem)
            assert(entries, problem)
            board = #entries > 0 and entries[1].m_nGlobalRank == 1 and entries[1].m_steamIDUser ~= "0"
        end)
    end)
    Steam.async.ISteamUserStats.GetNumberOfCurrentPlayers(function(r, err)
        assert(r, err)
        players = r.m_bSuccess == 1 and r.m_cPlayers > 0
    end)
    SubscribeToEvent("Update", "TestUpdate")
end

function TestUpdate()
    Steam.update(1 / 60)
    if WITH_BRIDGE and not loopback then
        local got = net.receiveConnection(right)
        if got then
            assert(got.connection == right and got.data == packet)
            loopback = true
        end
    end
    if stats and not achievement then
        local name = Steam.achievements.list()[1]
        achievement = name and Steam.achievements.get(name) ~= nil
    end
end

function Stop()
    if left then net.sockets.CloseConnection(left, 0, nil, false) end
    if right then net.sockets.CloseConnection(right, 0, nil, false) end
    Steam.shutdown()
    info(("stats=%s board=%s players=%s achievement=%s event=%s copied=%s loopback=%s"):format(stats,board,players,achievement,event,copied,loopback))
    assert(stats and board and players and achievement and event and (not WITH_BRIDGE or (copied and loopback)))
    info("PASS")
end
