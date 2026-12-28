-- UrhoX Steamworks
-- Copyright (c) TapTap.
-- SPDX-License-Identifier: MIT

local g = require("steamworks.generated")
local memory = require("steamworks.memory")
local M = { memory = memory, constants = g.constants, enums = g.enums }
local current

local function active()
    return assert(current, "Steam is not initialized")
end

local function bind(lib, name, result, ...)
    return lib:Bind(name, { returns = result, args = { ... } })
end

local function resolve(cls, method)
    local s = active()
    local symbol = "SteamAPI_" .. cls .. "_" .. method
    if s.bound[symbol] then return s.bound[symbol] end
    local access = g.accessors[cls]
    local getter = access[s.server and "gameserver" or "user"] or access.global
    assert(getter or not next(access), "Steam interface unavailable in this mode: " .. cls)
    local receiver = s.receivers[cls]
    if getter and not receiver then
        receiver = assert(bind(s.lib, getter, "ptr")(), "Steam interface unavailable: " .. getter)
        s.receivers[cls] = receiver
    end
    local sig = g.methods[cls][method]
    local args = { table.unpack(sig, 2) }
    if receiver then table.insert(args, 1, "ptr") end
    local lib, export = s.lib, symbol
    if g.bridge[symbol] then
        lib = assert(s.adapter, symbol .. " requires init({bridge=true}) and the optional adapter")
        export = "UX_" .. symbol
    end
    local fn = lib:Bind(export, { returns = sig[1], args = args })
    s.bound[symbol] = receiver and function(...) return fn(receiver, ...) end or fn
    return s.bound[symbol]
end

local function api(groups, async)
    local out = {}
    for cls, methods in pairs(groups) do
        out[cls] = setmetatable({}, { __index = function(t, name)
            assert(methods[name], "No Steam method " .. cls .. "." .. name)
            local function invoke(...)
                if not async then return resolve(cls, name)(...) end
                local args = table.pack(...)
                local done = args[args.n]
                assert(type(done) == "function", "Expected completion callback as last argument")
                local handle = resolve(cls, name)(table.unpack(args, 1, args.n - 1))
                return M.awaitCall(handle, methods[name], done)
            end
            rawset(t, name, invoke)
            return invoke
        end })
    end
    return out
end

---@type SteamRaw
M.raw = api(g.methods, false)
---@type SteamAsync
M.async = api(g.results, true)

function M.isInitialized() return current ~= nil end
function M.isRunning()
    assert(FFI, "Steam requires URHO3D_FFI=ON")
    return bind(FFI.load("steam_api64"), "SteamAPI_IsSteamRunning", "bool")()
end

local function timeoutValue(value)
    assert(type(value) == "number" and value > 0 and value < math.huge, "Invalid Steam timeout")
    return value
end

function M.init(options)
    assert(not current, "Steam already initialized")
    assert(FFI, "Steam requires a trusted UrhoX desktop Runtime with URHO3D_FFI=ON")
    options = options or {}
    local srv = options.server
    local s = {
        lib = FFI.load("steam_api64"), server = srv ~= nil, timeout = timeoutValue(options.timeout or 30),
        cleanup = {}, calls = {}, receivers = {}, bound = {}, listeners = {}
    }
    if options.bridge then s.adapter = FFI.load("urhox_steam") end
    s.close = bind(s.lib, srv and "SteamGameServer_Shutdown" or "SteamAPI_Shutdown", "void")
    local started
    if srv then
        local init = bind(s.lib, "SteamInternal_GameServer_Init", "bool", "u32", "u16", "u16", "u16", "i32", "cstring")
        started = init(srv.ip, 0, srv.gamePort, srv.queryPort, srv.mode, srv.version)
    else
        started = bind(s.lib, "SteamAPI_Init", "bool")()
    end
    if not started then return false end
    local ok, reason = pcall(function()
        bind(s.lib, "SteamAPI_ManualDispatch_Init", "void")()
        s.pipe = bind(s.lib, srv and "SteamGameServer_GetHSteamPipe" or "SteamAPI_GetHSteamPipe", "i32")()
        assert(s.pipe ~= 0, "Missing Steam pipe")
        s.flag = memory.alloc(1)
        s.msg = memory.alloc(24)
        s.run = bind(s.lib, "SteamAPI_ManualDispatch_RunFrame", "void", "i32")
        s.next = bind(s.lib, "SteamAPI_ManualDispatch_GetNextCallback", "bool", "i32", "ptr")
        s.release = bind(s.lib, "SteamAPI_ManualDispatch_FreeLastCallback", "void", "i32")
        s.result = bind(s.lib, "SteamAPI_ManualDispatch_GetAPICallResult", "bool", "i32", "u64", "ptr", "i32", "i32", "ptr")
        if s.adapter then s.copy = bind(s.adapter, "UX_CopyCallback", "bool", "ptr", "ptr", "i32") end
        current = s
        assert(not options.appId or M.raw.ISteamUtils.GetAppID() == options.appId, "Steam AppID mismatch")
    end)
    if not ok then
        current = nil
        if s.flag then s.flag:Free() end
        if s.msg then s.msg:Free() end
        s.close()
        error(reason, 0)
    end
    return true
end

---@param name SteamCallbackName
---@param listener fun(event: {name: string, id: integer, size: integer, data: table?})
---@return fun()
function M.on(name, listener)
    local s = active()
    assert(g.layouts[name] and g.layouts[name].id > 0 and type(listener) == "function", "Invalid Steam callback")
    assert(not (name == "GSStatsUnloaded_t" and not s.server or name == "UserStatsUnloaded_t" and s.server),
        "Steam stats callback unavailable in this mode")
    local set = s.listeners[name] or {}
    set[listener] = true
    s.listeners[name] = set
    return function()
        set[listener] = nil
        if not next(set) and s.listeners[name] == set then s.listeners[name] = nil end
    end
end

---@param handle integer|string
---@param name SteamCallbackName
---@param done fun(data: table?, err: string?)
---@param timeout? number
function M.awaitCall(handle, name, done, timeout)
    local s = active()
    assert(type(done) == "function", "Expected a completion callback")
    assert(g.layouts[name] and g.layouts[name].id > 0, "Unknown Steam call result")
    if math.type(handle) == "integer" then handle = tostring(handle) end
    if type(handle) ~= "string" or not handle:match("^[1-9]%d*$") or #handle > 20
        or (#handle == 20 and handle > "18446744073709551615") then
        done(nil, "Invalid Steam request for " .. name)
        return
    end
    assert(not s.calls[handle], "Duplicate Steam call handle")
    s.calls[handle] = { name = name, done = done, remaining = timeoutValue(timeout or s.timeout) }
    return handle
end

local function poll(s, dt)
    local handles = {}
    for h in pairs(s.calls) do handles[#handles + 1] = h end
    for _, handle in ipairs(handles) do
        local p = s.calls[handle]
        p.remaining = p.remaining - dt
        local ok, data = pcall(function()
            s.flag:Write("bool", 0, false)
            if not M.raw.ISteamUtils.IsAPICallCompleted(handle, s.flag) then
                if p.remaining <= 0 then error(p.name .. " timed out", 0) end
                return nil
            end
            if s.flag:Read("bool", 0) then
                error(p.name .. " I/O failure " .. M.raw.ISteamUtils.GetAPICallFailureReason(handle), 0)
            end
            local layout = g.layouts[p.name]
            return memory.using(layout.size, function(buffer)
                if not s.result(s.pipe, handle, buffer, layout.size, layout.id, s.flag) or s.flag:Read("bool", 0) then
                    error("Could not read " .. p.name, 0)
                end
                return memory.decode(p.name, buffer)
            end)
        end)
        if not ok or data then
            s.calls[handle] = nil
            if ok then p.done(data, nil) else p.done(nil, data) end
        end
    end
end

local function dispatch(s, dt)
    s.run(s.pipe)
    poll(s, dt)
    for i = 1, 256 do
        if not s.next(s.pipe, s.msg) then break end
        local deliveries = {}
        local ok, reason = pcall(function()
            local id, size = s.msg:Read("i32", 4), s.msg:Read("i32", 16)
            for name, set in pairs(s.listeners) do
                local layout = g.layouts[name]
                if layout.id == id and layout.size == size then
                    local data
                    if s.copy then
                        data = memory.using(size, function(buffer)
                            assert(s.copy(s.msg, buffer, size), "Steam callback copy failed")
                            return memory.decode(name, buffer)
                        end)
                    end
                    for listener in pairs(set) do
                        deliveries[#deliveries + 1] = function()
                            listener({ name = name, id = id, size = size, data = data })
                        end
                    end
                end
            end
        end)
        s.release(s.pipe)
        if not ok then error(reason, 0) end
        for _, fire in ipairs(deliveries) do fire() end
    end
end

function M.update(dt)
    local s = active()
    assert(not s.updating, "Recursive Steam.update")
    assert(type(dt) == "number" and dt >= 0 and dt < math.huge, "Pass elapsed seconds to Steam.update")
    s.updating = true
    local ok, reason = pcall(dispatch, s, dt)
    s.updating = false
    if not ok then error(reason, 0) end
end

function M._retain(free)
    local s = active()
    s.cleanup[free] = true
    return function()
        if s.cleanup[free] then
            s.cleanup[free] = nil
            free()
        end
    end
end

function M.shutdown()
    local s = current
    if not s then return end
    assert(not s.updating, "Call Steam.shutdown outside update")
    local failure
    for free in pairs(s.cleanup) do
        local ok, reason = pcall(free)
        if not ok then failure = failure or reason end
    end
    s.cleanup = {}
    current = nil
    s.msg:Free()
    s.flag:Free()
    s.close()
    for _, p in pairs(s.calls) do
        local ok, reason = pcall(p.done, nil, "Steam shut down")
        if not ok then failure = failure or reason end
    end
    s.calls, s.listeners = {}, {}
    if failure then error(failure, 0) end
end

function M.restartAppIfNecessary(appId)
    assert(not current, "Check Steam relaunch before init")
    assert(FFI, "Steam requires URHO3D_FFI=ON")
    return bind(FFI.load("steam_api64"), "SteamAPI_RestartAppIfNecessary", "bool", "u32")(appId)
end

function M._receive(read)
    local s = active()
    local adapter = assert(s.adapter, "Receiving Steam networking messages requires the optional native adapter")
    local take = bind(adapter, "UX_TakeMessage", "ptr", "ptr", "ptr")
    local copy = bind(adapter, "UX_CopyMessage", "bool", "ptr", "ptr", "i32")
    local release = resolve("SteamNetworkingMessage_t", "Release")
    return memory.using(8, function(slot)
        return memory.using(24, function(info)
            local received = read(slot)
            if received == 0 then return nil end
            assert(received == 1, "Steam receive failed")
            local message = assert(take(slot, info), "Missing Steam message")
            local ok, result = pcall(function()
                local n = info:Read("i32", 16)
                assert(n >= 0 and n <= 16 * 1024 * 1024, "Invalid Steam message length")
                local data = memory.using(math.max(1, n), function(b)
                    assert(copy(message, b, n), "Steam message copy failed")
                    return memory.bytes(b, n)
                end)
                return { peer = info:Read("u64", 0), connection = info:Read("u32", 8),
                    channel = info:Read("i32", 12), flags = info:Read("i32", 20), data = data }
            end)
            release(message)
            if not ok then error(result, 0) end
            return result
        end)
    end)
end

return M
