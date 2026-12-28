-- UrhoX Steamworks
-- Copyright (c) TapTap.
-- SPDX-License-Identifier: MIT

local Steam = require("urhox-steamworks")

function Start()
    if not Steam.init({appId = 480}) then
        log:Write(LOG_INFO, "Steam is unavailable")
        return
    end
    SubscribeToEvent("Update", "UpdateSteam")
    log:Write(LOG_INFO, "Signed in: " .. tostring(Steam.user.isLoggedOn()))
    Steam.leaderboards.find("Feet Traveled", function(board, err)
        if err then log:Write(LOG_WARNING, err) end
        if board then
            log:Write(LOG_INFO, "Steam leaderboard " .. board.name .. " has " .. board.entries .. " entries")
        end
    end)
end

function UpdateSteam(_, eventData)
    Steam.update(eventData:GetFloat("TimeStep"))
end

function Stop()
    Steam.shutdown()
end
