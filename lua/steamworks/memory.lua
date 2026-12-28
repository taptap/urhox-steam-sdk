-- UrhoX Steamworks
-- Copyright (c) TapTap.
-- SPDX-License-Identifier: MIT

local generated = require("steamworks.generated")
local layouts = generated.layouts
local M = {}
local widths = { bool=1, i8=1, u8=1, i16=2, u16=2, i32=4, u32=4, f32=4, i64=8, u64=8, f64=8 }

function M.alloc(n)
    assert(FFI, "Steam requires a trusted UrhoX desktop Runtime with URHO3D_FFI=ON")
    assert(math.type(n) == "integer" and n > 0 and n <= 0xffffffff, "Invalid Steam buffer size")
    return FFI.alloc(n)
end

function M.using(size, fn)
    local buffer = M.alloc(size)
    local result = table.pack(pcall(fn, buffer))
    buffer:Free()
    if not result[1] then error(result[2], 0) end
    return table.unpack(result, 2, result.n)
end

function M.bytes(buffer, count, offset)
    assert(math.type(count) == "integer" and count >= 0, "Invalid byte count")
    local parts, chars = {}, {}
    for start = 0, count - 1, 4096 do
        local n = math.min(4096, count - start)
        for i = 1, n do chars[i] = string.char(buffer:Read("u8", (offset or 0) + start + i - 1)) end
        parts[#parts + 1] = table.concat(chars, "", 1, n)
    end
    return table.concat(parts)
end

function M.write(buffer, data, offset)
    for i = 1, #data do buffer:Write("u8", (offset or 0) + i - 1, data:byte(i)) end
end

function M.text(buffer, offset, capacity)
    local chars = {}
    for i = 1, capacity do
        local value = buffer:Read("u8", offset + i - 1)
        if value == 0 then break end
        chars[i] = string.char(value)
    end
    return table.concat(chars)
end

function M.sizeOf(name)
    return assert(layouts[name], "Unknown Steam structure " .. name).size
end

function M.decode(name, buffer, offset)
    local layout = assert(layouts[name], "Unknown Steam structure " .. name)
    local out = {}
    for key, field in pairs(layout.fields) do
        local kind, start, n = field[1], (offset or 0) + field[2], field[3]
        local function read(i)
            if widths[kind] then return buffer:Read(kind, start + i * widths[kind]) end
            return M.decode(kind, buffer, start + i * M.sizeOf(kind))
        end
        if kind == "text" then
            out[key] = M.text(buffer, start, n)
        elseif n == 1 then
            out[key] = read(0)
        else
            local list = {}
            for i = 1, n do list[i] = read(i - 1) end
            out[key] = list
        end
    end
    if name == "SteamNetworkingIdentity" and out.m_cbSize == 8
        and out.m_eType == generated.enums.ESteamNetworkingIdentityType.k_ESteamNetworkingIdentityType_SteamID then
        out.steamID = buffer:Read("u64", (offset or 0) + layout.fields.m_szUnknownRawString[2])
        out.m_szUnknownRawString = ""
    end
    return out
end
return M
