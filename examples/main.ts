// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

import { Steam } from "urhox-steamworks";

// These globals are provided by the standalone UrhoX Runtime.
declare const console: { info(text: string): void };
declare function SubscribeToEvent(name: string, fn: (event: unknown, data: { GetFloat(key: string): number }) => void): void;

export function Start() {
    if (!Steam.init({ appId: 480 })) {
        console.info("Steam is unavailable");
        return;
    }
    SubscribeToEvent("Update", (_, data) => Steam.update(data.GetFloat("TimeStep")));
    console.info("Signed in: " + Steam.user.isLoggedOn());
    Steam.leaderboards.find("Feet Traveled").then(board => {
        if (board) console.info("Steam leaderboard " + board.name + " has " + board.entries + " entries");
    }).catch(err => console.info(String(err)));
}

export function Stop() {
    Steam.shutdown();
}
