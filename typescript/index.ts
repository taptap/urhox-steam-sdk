// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

import { init, shutdown, update, on, isRunning, isInitialized, raw, asyncAPI, awaitCall, guardSession, receive, restartAppIfNecessary } from "./core";
import { enums, constants, type Records } from "./generated";
import { memory, using, type Buffer } from "./memory";
export type { Records, Raw, Async, CallbackName } from "./generated";
export type { Options, SteamEvent } from "./core";
export type { Pointer, Buffer } from "./memory";

const { ISteamUser: user, ISteamFriends: friends, ISteamUserStats: stats, ISteamRemoteStorage: cloud,
    ISteamApps: apps, ISteamUGC: ugc, ISteamMatchmaking: lobby, ISteamNetworking: p2p,
    ISteamInventory: inventory, ISteamInput: input } = raw;
const immediate = enums.EFriendFlags.k_EFriendFlagImmediate;
const ok = enums.EResult.k_EResultOK;

function count(n: number, limit = 1_000_000) {
    if (!Number.isInteger(n) || n < 0 || n > limit) throw new RangeError("Unexpected Steam count " + n);
    return n;
}
function readRecord<K extends keyof Records>(name: K, fill: (b: Buffer) => void): Records[K] {
    return using(memory.sizeOf(name), b => { fill(b); return memory.decode(name, b); });
}
function ids(capacity: number, fill: (b: Buffer) => number): bigint[] {
    if (!count(capacity)) return [];
    return using(capacity * 8, b => Array.from({ length: count(fill(b), capacity) }, (_, i) => b.read("u64", i * 8)));
}
function withData<T>(data: Uint8Array, fn: (b: Buffer, length: number) => T): T {
    const n = count(data.length, 16 * 1024 * 1024);
    return using(Math.max(1, n), b => { memory.write(b, data); return fn(b, n); });
}

export interface Leaderboard { handle: bigint; name: string; entries: number }
const leaderboards = {
    async find(name: string): Promise<Leaderboard | null> {
        const check = guardSession();
        const r = await asyncAPI.ISteamUserStats.FindLeaderboard(name);
        check();
        if (!r.m_bLeaderboardFound) return null;
        const handle = r.m_hSteamLeaderboard;
        return { handle, name: stats.GetLeaderboardName(handle) ?? name, entries: stats.GetLeaderboardEntryCount(handle) };
    },
    async download(handle: bigint, first = 1, last = 10, mode = enums.ELeaderboardDataRequest.k_ELeaderboardDataRequestGlobal) {
        const check = guardSession();
        const r = await asyncAPI.ISteamUserStats.DownloadLeaderboardEntries(handle, mode, first, last);
        check();
        return Array.from({ length: count(r.m_cEntryCount) }, (_, i) => readRecord("LeaderboardEntry_t", b => {
            if (!stats.GetDownloadedLeaderboardEntry(r.m_hSteamLeaderboardEntries, i, b, null, 0))
                throw new Error("Failed to read leaderboard entry " + i);
        }));
    },
    upload: (handle: bigint, score: number, method = enums.ELeaderboardUploadScoreMethod.k_ELeaderboardUploadScoreMethodKeepBest) =>
        asyncAPI.ISteamUserStats.UploadLeaderboardScore(handle, method, score, null, 0),
};

const workshop = {
    subscribedItems() {
        const n = ugc.GetNumSubscribedItems();
        return ids(n, b => ugc.GetSubscribedItems(b, n));
    },
    getItemState: ugc.GetItemState,
    requestDetails: (id: bigint, maxAgeSeconds = 0) => asyncAPI.ISteamUGC.RequestUGCDetails(id, maxAgeSeconds),
    async queryDetails(items: readonly bigint[]) {
        if (!count(items.length, 1000)) return [];
        const check = guardSession();
        const query = using(items.length * 8, b => {
            items.forEach((id, i) => b.write("u64", 8 * i, id));
            return ugc.CreateQueryUGCDetailsRequest(b, items.length);
        });
        if (query === constants.k_UGCQueryHandleInvalid) throw new Error("Failed to create UGC query");
        const release = check.retain(() => ugc.ReleaseQueryUGCRequest(query));
        try {
            const r = await asyncAPI.ISteamUGC.SendQueryUGCRequest(query);
            check();
            if (r.m_eResult !== ok) throw new Error("UGC result " + r.m_eResult);
            return Array.from({ length: count(r.m_unNumResultsReturned, items.length) }, (_, i) =>
                readRecord("SteamUGCDetails_t", b => {
                    if (!ugc.GetQueryUGCResult(query, i, b)) throw new Error("Failed to read UGC item " + i);
                }));
        } finally {
            release();
        }
    },
};

export const Steam = {
    init, shutdown, update, on, isRunning, isInitialized, restartAppIfNecessary, raw, async: asyncAPI, awaitCall,
    memory, enums, constants, appId: raw.ISteamUtils.GetAppID,
    user: { getSteamID: user.GetSteamID, isLoggedOn: user.BLoggedOn, getSteamLevel: user.GetPlayerSteamLevel },
    friends: {
        getPersonaName: friends.GetPersonaName,
        getFriendCount: (flags = immediate) => friends.GetFriendCount(flags),
        getFriendByIndex: (index: number, flags = immediate) => friends.GetFriendByIndex(index, flags),
        getFriendPersonaName: friends.GetFriendPersonaName, getFriendPersonaState: friends.GetFriendPersonaState,
        setRichPresence: friends.SetRichPresence, clearRichPresence: friends.ClearRichPresence,
    },
    stats: {
        requestCurrent: stats.RequestCurrentStats,
        request: (id = user.GetSteamID()) => asyncAPI.ISteamUserStats.RequestUserStats(id),
        getInt: (name: string) => using(4, b => stats.GetStatInt32(name, b) ? b.read("i32", 0) : null),
        getFloat: (name: string) => using(4, b => stats.GetStatFloat(name, b) ? b.read("f32", 0) : null),
        setInt: stats.SetStatInt32, setFloat: stats.SetStatFloat, store: stats.StoreStats,
        currentPlayers: asyncAPI.ISteamUserStats.GetNumberOfCurrentPlayers,
    },
    achievements: {
        list: () => Array.from({ length: count(stats.GetNumAchievements()) }, (_, i) => stats.GetAchievementName(i)),
        get: (name: string) => using(1, b => stats.GetAchievement(name, b) ? b.read("bool", 0) : null),
        unlock: stats.SetAchievement, clear: stats.ClearAchievement, progress: stats.IndicateAchievementProgress,
    },
    leaderboards,
    cloud: {
        exists: cloud.FileExists, delete: cloud.FileDelete, isEnabledForApp: cloud.IsCloudEnabledForApp,
        isEnabledForAccount: cloud.IsCloudEnabledForAccount,
        list: () => using(4, b => Array.from({ length: count(cloud.GetFileCount()) }, (_, i) => {
            const name = cloud.GetFileNameAndSize(i, b);
            if (name === null) throw new Error("Failed to read cloud file name");
            return { name, size: b.read("i32", 0) };
        })),
        read(name: string) {
            if (!cloud.FileExists(name)) return null;
            const size = count(cloud.GetFileSize(name), 16 * 1024 * 1024);
            if (!size) return new Uint8Array();
            return using(size, b => {
                if (cloud.FileRead(name, b, size) !== size) throw new Error("Incomplete Steam Cloud read");
                return memory.bytes(b, size);
            });
        },
        write: (name: string, data: Uint8Array) => withData(data, (b, n) => cloud.FileWrite(name, b, n)),
    },
    ugc: workshop,
    matchmaking: {
        async list() {
            const check = guardSession();
            const r = await asyncAPI.ISteamMatchmaking.RequestLobbyList();
            check();
            return Array.from({ length: count(r.m_nLobbiesMatching) }, (_, i) => lobby.GetLobbyByIndex(i));
        },
        create: asyncAPI.ISteamMatchmaking.CreateLobby, join: asyncAPI.ISteamMatchmaking.JoinLobby, leave: lobby.LeaveLobby,
        members: (id: bigint) => Array.from({ length: count(lobby.GetNumLobbyMembers(id)) }, (_, i) => lobby.GetLobbyMemberByIndex(id, i)),
        getData: lobby.GetLobbyData, setData: lobby.SetLobbyData, getOwner: lobby.GetLobbyOwner,
    },
    networking: {
        sockets: raw.ISteamNetworkingSockets, messages: raw.ISteamNetworkingMessages,
        sendConnection: (connection: number, data: Uint8Array, flags = constants.k_nSteamNetworkingSend_Reliable) =>
            withData(data, (b, n) => raw.ISteamNetworkingSockets.SendMessageToConnection(connection, b, n, flags, null)),
        receiveConnection: (connection: number) => receive(b => raw.ISteamNetworkingSockets.ReceiveMessagesOnConnection(connection, b, 1)),
        receiveGroup: (group: number) => receive(b => raw.ISteamNetworkingSockets.ReceiveMessagesOnPollGroup(group, b, 1)),
        receiveMessage: (channel = 0) => receive(b => raw.ISteamNetworkingMessages.ReceiveMessagesOnChannel(channel, b, 1)),
        acceptSession: (peer: bigint) => using(memory.sizeOf("SteamNetworkingIdentity"), remote => {
            raw.SteamNetworkingIdentity.SetSteamID64(remote, peer);
            return raw.ISteamNetworkingMessages.AcceptSessionWithUser(remote);
        }),
        sendMessage: (peer: bigint, data: Uint8Array, flags = constants.k_nSteamNetworkingSend_Reliable, channel = 0) =>
            using(memory.sizeOf("SteamNetworkingIdentity"), remote => {
                raw.SteamNetworkingIdentity.SetSteamID64(remote, peer);
                return withData(data, (b, n) => raw.ISteamNetworkingMessages.SendMessageToUser(remote, b, n, flags, channel));
            }),
        acceptP2PSession: p2p.AcceptP2PSessionWithUser, closeP2PSession: p2p.CloseP2PSessionWithUser,
        sendP2P: (peer: bigint, data: Uint8Array, mode = enums.EP2PSend.k_EP2PSendReliable, channel = 0) =>
            withData(data, (b, n) => p2p.SendP2PPacket(peer, b, n, mode, channel)),
        receiveP2P(channel = 0) {
            return using(4, n => {
                if (!p2p.IsP2PPacketAvailable(n, channel)) return null;
                const size = count(n.read("u32", 0), 1024 * 1024);
                return using(8, id => using(Math.max(1, size), b => {
                    if (!p2p.ReadP2PPacket(b, size, n, id, channel)) return null;
                    return { peer: id.read("u64", 0), data: memory.bytes(b, count(n.read("u32", 0), size)) };
                }));
            });
        },
    },
    apps: {
        isSubscribed: apps.BIsSubscribed, isSubscribedApp: apps.BIsSubscribedApp, isDlcInstalled: apps.BIsDlcInstalled,
        getOwner: apps.GetAppOwner, language: apps.GetCurrentGameLanguage,
        listDlc: () => using(4, id => using(1, available => using(512, b => {
            const items = [];
            const n = count(apps.GetDLCCount());
            for (let i = 0; i < n; i++) {
                if (apps.BGetDLCDataByIndex(i, id, available, b, 512))
                    items.push({ appId: id.read("u32", 0), available: available.read("bool", 0), name: memory.text(b, 0, 512) });
            }
            return items;
        }))),
    },
    overlay: {
        isEnabled: raw.ISteamUtils.IsOverlayEnabled, open: friends.ActivateGameOverlay, invite: friends.ActivateGameOverlayInviteDialog,
        store: (appId: number, flags = 0) => friends.ActivateGameOverlayToStore(appId, flags),
        web: (url: string, mode = 0) => friends.ActivateGameOverlayToWebPage(url, mode),
    },
    input: {
        init: (explicit = false) => input.Init(explicit), shutdown: input.Shutdown, runFrame: () => input.RunFrame(false),
        controllers: () => ids(16, input.GetConnectedControllers),
        actionSet: input.GetActionSetHandle, activate: input.ActivateActionSet,
        digitalHandle: input.GetDigitalActionHandle, analogHandle: input.GetAnalogActionHandle,
        digital: (device: bigint, action: bigint) => readRecord("InputDigitalActionData_t", b => input.GetDigitalActionData(device, action, b)),
        analog: (device: bigint, action: bigint) => readRecord("InputAnalogActionData_t", b => input.GetAnalogActionData(device, action, b)),
        motion: (device: bigint) => readRecord("InputMotionData_t", b => input.GetMotionData(device, b)),
    },
    inventory: {
        requestAll: () => using(4, b => inventory.GetAllItems(b) ? b.read("i32", 0) : null),
        status: inventory.GetResultStatus, destroy: inventory.DestroyResult,
        items(handle: number) {
            return using(4, n => {
                if (!inventory.GetResultItems(handle, null, n)) return null;
                const capacity = count(n.read("u32", 0));
                if (!capacity) return [];
                const stride = memory.sizeOf("SteamItemDetails_t");
                return using(capacity * stride, b => {
                    if (!inventory.GetResultItems(handle, b, n)) return null;
                    return Array.from({ length: count(n.read("u32", 0), capacity) }, (_, i) => memory.decode("SteamItemDetails_t", b, i * stride));
                });
            });
        },
    },
};
