-- UrhoX Steamworks
-- Copyright (c) TapTap.
-- SPDX-License-Identifier: MIT

local Steam = require("steamworks.core")
local memory = Steam.memory
local using = memory.using
local raw, async = Steam.raw, Steam.async
local user, friends, stats = raw.ISteamUser, raw.ISteamFriends, raw.ISteamUserStats
local apps, cloud, ugc = raw.ISteamApps, raw.ISteamRemoteStorage, raw.ISteamUGC
local lobby, p2p, input, inventory = raw.ISteamMatchmaking, raw.ISteamNetworking, raw.ISteamInput, raw.ISteamInventory
local immediate = Steam.enums.EFriendFlags.k_EFriendFlagImmediate

local function count(n, limit)
    assert(math.type(n) == "integer" and n >= 0 and n <= (limit or 1000000), "Unexpected Steam count " .. tostring(n))
    return n
end

local function list(n, read)
    local out = {}
    for i = 1, count(n) do out[i] = read(i - 1) end
    return out
end

local function ids(capacity, fill)
    if count(capacity) == 0 then return {} end
    return using(capacity * 8, function(b)
        return list(count(fill(b), capacity), function(i) return b:Read("u64", i * 8) end)
    end)
end

local function readRecord(name, fill)
    return using(memory.sizeOf(name), function(b)
        fill(b)
        return memory.decode(name, b)
    end)
end

local function withData(data, fn)
    assert(type(data) == "string", "Expected binary string")
    local n = count(#data, 16 * 1024 * 1024)
    return using(math.max(1, n), function(b)
        memory.write(b, data)
        return fn(b, n)
    end)
end

local function map(done, convert)
    assert(type(done) == "function", "Expected a completion callback")
    return function(data, err)
        if err then return done(nil, err) end
        local ok, result = pcall(convert, data)
        if not ok then return done(nil, result) end
        return done(result, nil)
    end
end

Steam.appId = raw.ISteamUtils.GetAppID
Steam.user = { getSteamID = user.GetSteamID, isLoggedOn = user.BLoggedOn, getSteamLevel = user.GetPlayerSteamLevel }
Steam.friends = {
    getPersonaName = friends.GetPersonaName,
    getFriendCount = function(flags) return friends.GetFriendCount(flags or immediate) end,
    getFriendByIndex = function(i, flags) return friends.GetFriendByIndex(i, flags or immediate) end,
    getFriendPersonaName = friends.GetFriendPersonaName, getFriendPersonaState = friends.GetFriendPersonaState,
    setRichPresence = friends.SetRichPresence, clearRichPresence = friends.ClearRichPresence
}

local function readStat(fn, kind, bytes)
    return function(name)
        return using(bytes, function(b)
            if fn(name, b) then return b:Read(kind, 0) end
        end)
    end
end

Steam.stats = {
    requestCurrent = stats.RequestCurrentStats,
    request = function(id, done)
        if type(id) == "function" then done, id = id, nil end
        return async.ISteamUserStats.RequestUserStats(id or user.GetSteamID(), done)
    end,
    getInt = readStat(stats.GetStatInt32, "i32", 4), getFloat = readStat(stats.GetStatFloat, "f32", 4),
    setInt = stats.SetStatInt32, setFloat = stats.SetStatFloat, store = stats.StoreStats,
    currentPlayers = async.ISteamUserStats.GetNumberOfCurrentPlayers
}
Steam.achievements = {
    list = function() return list(stats.GetNumAchievements(), stats.GetAchievementName) end,
    get = readStat(stats.GetAchievement, "bool", 1),
    unlock = stats.SetAchievement, clear = stats.ClearAchievement, progress = stats.IndicateAchievementProgress
}

Steam.leaderboards = {}
function Steam.leaderboards.find(name, done)
    return async.ISteamUserStats.FindLeaderboard(name, map(done, function(r)
        if r.m_bLeaderboardFound == 0 then return nil end
        local h = r.m_hSteamLeaderboard
        return { handle = h, name = stats.GetLeaderboardName(h) or name, entries = stats.GetLeaderboardEntryCount(h) }
    end))
end

function Steam.leaderboards.download(handle, first, last, mode, done)
    if type(first) == "function" then done, first = first, nil end
    if type(mode) == "function" then done, mode = mode, nil end
    mode = mode or Steam.enums.ELeaderboardDataRequest.k_ELeaderboardDataRequestGlobal
    return async.ISteamUserStats.DownloadLeaderboardEntries(handle, mode, first or 1, last or 10, map(done, function(r)
        return list(r.m_cEntryCount, function(i)
            return readRecord("LeaderboardEntry_t", function(b)
                assert(stats.GetDownloadedLeaderboardEntry(r.m_hSteamLeaderboardEntries, i, b, nil, 0), "Failed to read leaderboard entry")
            end)
        end)
    end))
end

function Steam.leaderboards.upload(handle, score, method, done)
    if type(method) == "function" then done, method = method, nil end
    method = method or Steam.enums.ELeaderboardUploadScoreMethod.k_ELeaderboardUploadScoreMethodKeepBest
    return async.ISteamUserStats.UploadLeaderboardScore(handle, method, score, nil, 0, done)
end

Steam.cloud = {
    exists = cloud.FileExists, delete = cloud.FileDelete, isEnabledForApp = cloud.IsCloudEnabledForApp,
    isEnabledForAccount = cloud.IsCloudEnabledForAccount
}
function Steam.cloud.list()
    return using(4, function(b)
        return list(cloud.GetFileCount(), function(i)
            local name = assert(cloud.GetFileNameAndSize(i, b), "Failed to read cloud file name")
            return { name = name, size = b:Read("i32", 0) }
        end)
    end)
end

function Steam.cloud.read(name)
    if not cloud.FileExists(name) then return nil end
    local size = count(cloud.GetFileSize(name), 16 * 1024 * 1024)
    if size == 0 then return "" end
    return using(size, function(b)
        assert(cloud.FileRead(name, b, size) == size, "Incomplete Steam Cloud read")
        return memory.bytes(b, size)
    end)
end

function Steam.cloud.write(name, data)
    return withData(data, function(b, n) return cloud.FileWrite(name, b, n) end)
end

Steam.ugc = { getItemState = ugc.GetItemState }
function Steam.ugc.subscribedItems()
    local n = ugc.GetNumSubscribedItems()
    return ids(n, function(b) return ugc.GetSubscribedItems(b, n) end)
end

function Steam.ugc.requestDetails(id, maxAge, done)
    if type(maxAge) == "function" then done, maxAge = maxAge, nil end
    return async.ISteamUGC.RequestUGCDetails(id, maxAge or 0, done)
end

function Steam.ugc.queryDetails(items, done)
    assert(type(done) == "function", "Expected a completion callback")
    if count(#items, 1000) == 0 then return done({}, nil) end
    local query = using(#items * 8, function(b)
        for i, id in ipairs(items) do b:Write("u64", (i - 1) * 8, id) end
        return ugc.CreateQueryUGCDetailsRequest(b, #items)
    end)
    if query == Steam.constants.k_UGCQueryHandleInvalid then return done(nil, "Failed to create UGC query") end
    local release = Steam._retain(function() ugc.ReleaseQueryUGCRequest(query) end)
    local complete = map(function(data, err)
        release()
        return done(data, err)
    end, function(r)
        assert(r.m_eResult == Steam.enums.EResult.k_EResultOK, "UGC result " .. r.m_eResult)
        return list(count(r.m_unNumResultsReturned, #items), function(i)
            return readRecord("SteamUGCDetails_t", function(b)
                assert(ugc.GetQueryUGCResult(query, i, b), "Failed to read UGC item")
            end)
        end)
    end)
    local ok, handle = pcall(async.ISteamUGC.SendQueryUGCRequest, query, complete)
    if not ok then release() error(handle, 0) end
    return handle
end

Steam.matchmaking = {
    create = async.ISteamMatchmaking.CreateLobby, join = async.ISteamMatchmaking.JoinLobby, leave = lobby.LeaveLobby,
    getData = lobby.GetLobbyData, setData = lobby.SetLobbyData, getOwner = lobby.GetLobbyOwner
}
function Steam.matchmaking.list(done)
    return async.ISteamMatchmaking.RequestLobbyList(map(done, function(r)
        return list(r.m_nLobbiesMatching, lobby.GetLobbyByIndex)
    end))
end
function Steam.matchmaking.members(id)
    return list(lobby.GetNumLobbyMembers(id), function(i) return lobby.GetLobbyMemberByIndex(id, i) end)
end

Steam.networking = {
    sockets = raw.ISteamNetworkingSockets, messages = raw.ISteamNetworkingMessages,
    acceptP2PSession = p2p.AcceptP2PSessionWithUser, closeP2PSession = p2p.CloseP2PSessionWithUser
}
function Steam.networking.sendConnection(connection, data, flags)
    return withData(data, function(b, n)
        return raw.ISteamNetworkingSockets.SendMessageToConnection(connection, b, n, flags or Steam.constants.k_nSteamNetworkingSend_Reliable, nil)
    end)
end

function Steam.networking.receiveConnection(connection)
    return Steam._receive(function(b) return raw.ISteamNetworkingSockets.ReceiveMessagesOnConnection(connection, b, 1) end)
end

function Steam.networking.receiveGroup(group)
    return Steam._receive(function(b) return raw.ISteamNetworkingSockets.ReceiveMessagesOnPollGroup(group, b, 1) end)
end

function Steam.networking.receiveMessage(channel)
    return Steam._receive(function(b) return raw.ISteamNetworkingMessages.ReceiveMessagesOnChannel(channel or 0, b, 1) end)
end

function Steam.networking.acceptSession(peer)
    return using(memory.sizeOf("SteamNetworkingIdentity"), function(remote)
        raw.SteamNetworkingIdentity.SetSteamID64(remote, peer)
        return raw.ISteamNetworkingMessages.AcceptSessionWithUser(remote)
    end)
end

function Steam.networking.sendMessage(peer, data, flags, channel)
    flags = flags or Steam.constants.k_nSteamNetworkingSend_Reliable
    return using(memory.sizeOf("SteamNetworkingIdentity"), function(remote)
        raw.SteamNetworkingIdentity.SetSteamID64(remote, peer)
        return withData(data, function(b, n)
            return raw.ISteamNetworkingMessages.SendMessageToUser(remote, b, n, flags, channel or 0)
        end)
    end)
end

function Steam.networking.sendP2P(peer, data, mode, channel)
    return withData(data, function(b, n)
        return p2p.SendP2PPacket(peer, b, n, mode or Steam.enums.EP2PSend.k_EP2PSendReliable, channel or 0)
    end)
end

function Steam.networking.receiveP2P(channel)
    channel = channel or 0
    return using(4, function(n)
        if not p2p.IsP2PPacketAvailable(n, channel) then return nil end
        local size = count(n:Read("u32", 0), 1024 * 1024)
        return using(8, function(id)
            return using(math.max(1, size), function(b)
                if not p2p.ReadP2PPacket(b, size, n, id, channel) then return nil end
                return { peer = id:Read("u64", 0), data = memory.bytes(b, count(n:Read("u32", 0), size)) }
            end)
        end)
    end)
end

Steam.apps = {
    isSubscribed = apps.BIsSubscribed, isSubscribedApp = apps.BIsSubscribedApp, isDlcInstalled = apps.BIsDlcInstalled,
    getOwner = apps.GetAppOwner, language = apps.GetCurrentGameLanguage
}
function Steam.apps.listDlc()
    return using(4, function(id)
        return using(1, function(available)
            return using(512, function(b)
                local items = {}
                for i = 0, count(apps.GetDLCCount()) - 1 do
                    if apps.BGetDLCDataByIndex(i, id, available, b, 512) then
                        items[#items + 1] = { appId = id:Read("u32", 0), available = available:Read("bool", 0), name = memory.text(b, 0, 512) }
                    end
                end
                return items
            end)
        end)
    end)
end

Steam.overlay = {
    isEnabled = raw.ISteamUtils.IsOverlayEnabled, open = friends.ActivateGameOverlay, invite = friends.ActivateGameOverlayInviteDialog,
    store = function(appId, flags) return friends.ActivateGameOverlayToStore(appId, flags or 0) end,
    web = function(url, mode) return friends.ActivateGameOverlayToWebPage(url, mode or 0) end
}
Steam.input = {
    init = function(explicit) return input.Init(explicit or false) end,
    shutdown = input.Shutdown, runFrame = function() input.RunFrame(false) end,
    controllers = function() return ids(16, input.GetConnectedControllers) end,
    actionSet = input.GetActionSetHandle, activate = input.ActivateActionSet,
    digitalHandle = input.GetDigitalActionHandle, analogHandle = input.GetAnalogActionHandle,
    digital = function(device, action)
        return readRecord("InputDigitalActionData_t", function(b) input.GetDigitalActionData(device, action, b) end)
    end,
    analog = function(device, action)
        return readRecord("InputAnalogActionData_t", function(b) input.GetAnalogActionData(device, action, b) end)
    end,
    motion = function(device)
        return readRecord("InputMotionData_t", function(b) input.GetMotionData(device, b) end)
    end
}

Steam.inventory = { status = inventory.GetResultStatus, destroy = inventory.DestroyResult }
function Steam.inventory.requestAll()
    return using(4, function(b)
        if inventory.GetAllItems(b) then return b:Read("i32", 0) end
    end)
end

function Steam.inventory.items(handle)
    return using(4, function(n)
        if not inventory.GetResultItems(handle, nil, n) then return nil end
        local capacity = count(n:Read("u32", 0))
        if capacity == 0 then return {} end
        local stride = memory.sizeOf("SteamItemDetails_t")
        return using(capacity * stride, function(b)
            if not inventory.GetResultItems(handle, b, n) then return nil end
            return list(count(n:Read("u32", 0), capacity), function(i)
                return memory.decode("SteamItemDetails_t", b, i * stride)
            end)
        end)
    end)
end

return Steam
