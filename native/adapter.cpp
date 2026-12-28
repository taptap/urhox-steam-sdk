// UrhoX Steamworks
// Copyright (c) TapTap.
// SPDX-License-Identifier: MIT

// Optional Win64 adapter. Only typed value transfers and scoped callback copies live here.
#include <steam/steam_api_flat.h>
#include <cstddef>
#include <cstring>

#define UX_EXPORT extern "C" __declspec(dllexport)

static_assert(sizeof(CallbackMsg_t) == 24 && offsetof(CallbackMsg_t, m_iCallback) == 4);
static_assert(offsetof(CallbackMsg_t, m_cubParam) == 16 && sizeof(void*) == 8);
static_assert(offsetof(UserStatsReceived_t, m_steamIDUser) == 12);

UX_EXPORT bool UX_CopyCallback(const CallbackMsg_t* message, void* output, int capacity)
{
    if (!message || !message->m_pubParam || !output || capacity <= 0 || message->m_cubParam != capacity)
        return false;
    std::memcpy(output, message->m_pubParam, capacity);
    return true;
}

#define UX_ACTIONS(Prefix, Device, Digital, Analog) \
    UX_EXPORT void UX_SteamAPI_##Prefix##_GetDigitalActionData(Prefix* api, Device device, Digital action, InputDigitalActionData_t* out) \
    { if (api && out) *out = SteamAPI_##Prefix##_GetDigitalActionData(api, device, action); } \
    UX_EXPORT void UX_SteamAPI_##Prefix##_GetAnalogActionData(Prefix* api, Device device, Analog action, InputAnalogActionData_t* out) \
    { if (api && out) *out = SteamAPI_##Prefix##_GetAnalogActionData(api, device, action); } \
    UX_EXPORT void UX_SteamAPI_##Prefix##_GetMotionData(Prefix* api, Device device, InputMotionData_t* out) \
    { if (api && out) *out = SteamAPI_##Prefix##_GetMotionData(api, device); }

UX_ACTIONS(ISteamInput, InputHandle_t, InputDigitalActionHandle_t, InputAnalogActionHandle_t)
UX_ACTIONS(ISteamController, ControllerHandle_t, ControllerDigitalActionHandle_t, ControllerAnalogActionHandle_t)

UX_EXPORT bool UX_SteamAPI_ISteamParties_GetBeaconLocationData(ISteamParties* api, const SteamPartyBeaconLocation_t* location,
    ESteamPartyBeaconLocationData data, char* text, int capacity)
{
    return api && location && SteamAPI_ISteamParties_GetBeaconLocationData(api, *location, data, text, capacity);
}

UX_EXPORT SNetListenSocket_t UX_SteamAPI_ISteamNetworking_CreateListenSocket(ISteamNetworking* api, int channel,
    const SteamIPAddress_t* ip, uint16 port, bool relay)
{
    return api && ip ? SteamAPI_ISteamNetworking_CreateListenSocket(api, channel, *ip, port, relay) : 0;
}

UX_EXPORT SNetSocket_t UX_SteamAPI_ISteamNetworking_CreateConnectionSocket(ISteamNetworking* api,
    const SteamIPAddress_t* ip, uint16 port, int timeout)
{
    return api && ip ? SteamAPI_ISteamNetworking_CreateConnectionSocket(api, *ip, port, timeout) : 0;
}

UX_EXPORT void UX_SteamAPI_ISteamGameServer_GetPublicIP(ISteamGameServer* api, SteamIPAddress_t* out)
{
    if (api && out)
        *out = SteamAPI_ISteamGameServer_GetPublicIP(api);
}

// The SDK owns the payload. Only copy scalar metadata to script-owned storage.
// The caller releases the returned opaque message in a finally block.
struct MessageInfo
{
    uint64 peer;
    uint32 connection;
    int channel;
    int size;
    int flags;
};
static_assert(sizeof(MessageInfo) == 24 && offsetof(MessageInfo, size) == 16);

UX_EXPORT SteamNetworkingMessage_t* UX_TakeMessage(SteamNetworkingMessage_t** slot, MessageInfo* info)
{
    if (!slot || !*slot || !info)
        return nullptr;
    SteamNetworkingMessage_t* message = *slot;
    *slot = nullptr;
    *info = { message->m_identityPeer.GetSteamID64(), message->m_conn, message->m_nChannel, message->m_cbSize, message->m_nFlags };
    return message;
}

UX_EXPORT bool UX_CopyMessage(const SteamNetworkingMessage_t* message, void* output, int capacity)
{
    if (!message || !output || capacity < 0 || capacity != message->m_cbSize)
        return false;
    if (!capacity)
        return true;
    if (!message->m_pData)
        return false;
    std::memcpy(output, message->m_pData, capacity);
    return true;
}
