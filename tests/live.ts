// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

import { Steam } from "../typescript";
import { accessors, methods, bridge } from "../typescript/generated";
import { host } from "../typescript/memory";
declare const console: { info(text: string): void };
declare function SubscribeToEvent(event: string, fn: () => void): void;
declare const WITH_BRIDGE: boolean;
let stats = false, board = false, players = false, achievement = false, event = false, copied = false;
let error: unknown;
let left = 0, right = 0, loopback = false;
const packet = new Uint8Array([0, 84, 255, 0, 1]);
const net = Steam.networking;
function check(ok: unknown, message: string) { if (!ok) throw new Error(message); }
// Preflight all generated signatures without calling any of the bound methods.
function checkBindings() {
    const sdk = host().load("steam_api64");
    const adapter = WITH_BRIDGE ? host().load("urhox_steam") : undefined;
    let total = 0;
    for (const [cls, group] of Object.entries(methods)) {
        const getters = Object.values(accessors[cls]);
        for (const getter of getters) sdk.bind(getter, { returns: "ptr", args: [] });
        for (const [name, [returns, ...args]] of Object.entries(group)) {
            const key = "SteamAPI_" + cls + "_" + name;
            if (getters.length) args.unshift("ptr");
            if (bridge[key]) {
                if (!adapter) continue;
                adapter.bind("UX_" + key, {returns, args});
            } else sdk.bind(key, {returns, args});
            total++;
        }
    }
    check(total === (WITH_BRIDGE ? 991 : 981), "Signature count");
    console.info("SDK_TEST bound " + total + " signatures");
}
function fail(e: unknown) { error = e; console.info("SDK_TEST " + String(e)); }
export function Start() {
    check(Steam.init({appId: 480, bridge: WITH_BRIDGE}), "Steam initialization");
    checkBindings();
    if (WITH_BRIDGE) {
        Steam.memory.using(4, a => Steam.memory.using(4, b => {
            check(net.sockets.CreateSocketPair(a, b, false, null, null), "in-process socket pair");
            left = a.read("u32", 0);
            right = b.read("u32", 0);
        }));
        check(net.sendConnection(left, packet) === 1, "send");
        net.sockets.FlushMessagesOnConnection(left);
    }
    const id = Steam.user.getSteamID();
    check(Steam.user.isLoggedOn() && id > 9007199254740991n && Steam.friends.getPersonaName() && Steam.friends.getFriendCount() >= 0, "user");
    check(Steam.appId() === 480 && Steam.apps.isSubscribed() && Steam.apps.language(), "app");
    check(Array.isArray(Steam.apps.listDlc()) && typeof Steam.cloud.isEnabledForApp() === "boolean", "DLC and cloud metadata");
    check(Array.isArray(Steam.ugc.subscribedItems()) && typeof Steam.overlay.isEnabled() === "boolean", "UGC and overlay");
    console.info("SDK_TEST signed in, identity and friend count valid");
    Steam.on("UserStatsReceived_t", e => {
        event = true;
        if (e.data?.m_steamIDUser === id && e.data.m_eResult === 1) copied = true;
    });
    check(Steam.stats.requestCurrent(), "RequestCurrentStats");
    Steam.stats.request().then(r => {
        stats = r.m_nGameID === 480n && r.m_eResult === 1 && r.m_steamIDUser === id;
    }).catch(fail);
    Steam.leaderboards.find("Feet Traveled").then(async r => {
        if (!r || r.name !== "Feet Traveled") throw new Error("Leaderboard not found");
        const entries = await Steam.leaderboards.download(r.handle, 1, 3);
        board = entries.length > 0 && entries[0].m_nGlobalRank === 1 && entries[0].m_steamIDUser > 0n;
    }).catch(fail);
    Steam.async.ISteamUserStats.GetNumberOfCurrentPlayers().then(r => {
        players = !!r.m_bSuccess && r.m_cPlayers > 0;
    }).catch(fail);
    SubscribeToEvent("Update", () => {
        Steam.update(1 / 60);
        if (WITH_BRIDGE && !loopback) {
            const got = net.receiveConnection(right);
            if (got) {
                check(got.connection === right && got.data.join() === packet.join(), "binary round trip");
                loopback = true;
            }
        }
        if (stats && !achievement) {
            const name = Steam.achievements.list()[0];
            achievement = !!name && Steam.achievements.get(name) !== null;
        }
    });
}
export function Stop() {
    if (left) net.sockets.CloseConnection(left, 0, null, false);
    if (right) net.sockets.CloseConnection(right, 0, null, false);
    Steam.shutdown();
    console.info("SDK_TEST " + JSON.stringify({stats, board, players, achievement, event, copied, loopback}));
    check(stats && board && players && achievement && event && (!WITH_BRIDGE || (copied && loopback)) && !error, "Incomplete TS test");
    console.info("SDK_TEST PASS");
}
