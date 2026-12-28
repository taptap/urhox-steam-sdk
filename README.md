# UrhoX Steamworks

面向可信 Windows x64 独立游戏的 Lua 5.4 和 TypeScript SDK。当前绑定基于 Steamworks 1.57 的 `steam_api.json`、`steam_api_flat.h` 和本机 C++ 布局测量。引擎只需要通用 NativeFFI 扩展，Steam 相关代码留在本仓库。

- [Lua 入口](lua/urhox-steamworks.lua) · [Lua 示例](examples/main.lua) · [Lua 类型提示](lua/steamworks/types.lua)
- [TypeScript 入口](typescript/index.ts) · [TypeScript 示例](examples/main.ts) · [TypeScript 声明和元数据](typescript/generated.ts)
- [逐接口覆盖清单](COVERAGE.md) · [原生适配器](native/adapter.cpp) · [Valve 的 Steamworks API 和手动分发说明](https://partner.steamgames.com/doc/sdk/api)

## 接入游戏

1. 使用启用了 `URHO3D_FFI=ON` 的 UrhoXRuntime。Lua 需要 Lua 5.4，TS 需要 JS 运行时和支持 ES2020 的打包器。FFI 允许脚本调用本机代码，只给可信游戏开启。运行外部用户脚本的 Maker 宿主应在构建时关闭此选项。
2. 从自己的 Steamworks SDK 1.57 复制 `redistributable_bin/win64/steam_api64.dll` 到 **可执行文件旁的 Native 目录**。此仓库不分发 Valve SDK、头文件和 DLL。完整的事件数据、现代网络消息接收和 10 个结构体按值传递的方法还要放入下文的 `urhox_steam.dll`。
3. 本机运行示例时，登录 Steam，在进程工作目录创建只含 `480` 的 `steam_appid.txt`，使用 Spacewar 的示例数据。游戏换成自己的 AppID 和后台配置。`init` 的 `appId` 仅校验 Steam 实际分配的应用，不切换应用。发布包移除开发用的 `steam_appid.txt`。
4. Lua 游戏把 `lua/` **里面的内容**复制到游戏的 `scripts/`。`types.lua` 只给编辑器提供注解。TS 游戏可以用 `npm install --save "file:../urhox-steam-sdk"` 引用本地源码包，把相对路径换成仓库位置。构建游戏入口时把此依赖一起打入包内。

```text
Runtime/
  UrhoXRuntime.exe
  Native/
    steam_api64.dll
    urhox_steam.dll           可选
Game/
  scripts/
    main.lua                 Lua 游戏入口
    urhox-steamworks.lua
    steamworks/
      core.lua
      generated.lua
      memory.lua
    main.js                  TS 游戏编译后的入口
```

TS 游戏使用 UrhoX 的 TypeScript 构建流程，或执行以下等价的打包命令。Lua 和 TS 示例可以分别作为主入口。

```powershell
esbuild src/main.ts --bundle --platform=neutral --target=es2020 --format=iife --global-name=__uxEntry --outfile=scripts/main.js
```

## 第一次调用

以下代码使用示例应用中已存在的 `Feet Traveled` 排行榜。只打印排行榜名称和条数。复制到项目时也可以直接采用上面的完整示例文件。

```ts
import { Steam } from "urhox-steamworks";

export function Start() {
    if (!Steam.init({ appId: 480 })) return;
    SubscribeToEvent("Update", (_, data) => Steam.update(data.GetFloat("TimeStep")));
    const id = Steam.user.getSteamID();
    Steam.leaderboards.find("Feet Traveled").then(board => {
        if (board) console.info(board.name + " " + board.entries);
    }).catch(error => console.info(String(error)));
}

export function Stop() {
    Steam.shutdown();
}
```

```lua
local Steam = require("urhox-steamworks")

function Start()
    if not Steam.init({appId = 480}) then return end
    SubscribeToEvent("Update", "UpdateSteam")
    local id = Steam.user.getSteamID()
    Steam.leaderboards.find("Feet Traveled", function(board, err)
        if err then log:Write(LOG_WARNING, err) end
        if board then log:Write(LOG_INFO, board.name .. " " .. board.entries) end
    end)
end

function UpdateSteam(_, data)
    Steam.update(data:GetFloat("TimeStep"))
end

function Stop()
    Steam.shutdown()
end
```

## 三种调用方式

| 入口 | 使用场景 | 示例 |
| --- | --- | --- |
| `Steam.user` 等常用模块 | 处理常见输出参数和临时内存 | `Steam.friends.getFriendCount()` |
| `Steam.raw` | 与 Valve 平铺 API 的名字和参数对应 | `Steam.raw.ISteamFriends.GetFriendCount(4)` |
| `Steam.async` | 自动等待有 `callresult` 声明的 80 个请求 | TS 用 `await Steam.async.ISteamUserStats.GetNumberOfCurrentPlayers()`，Lua 用 `Steam.async.ISteamUserStats.GetNumberOfCurrentPlayers(done)` |

接口实例根据客户端或游戏服务器模式延迟取得。带有实例访问器的方法不需要手动传 `self`。结构体工具函数和只有外部实例的接口需要显式传入首个指针，详见 [Receiver 列](COVERAGE.md)。重载以平铺别名区分，例如 `GetStatInt32` 和 `GetStatFloat`。Lua 调用 SDK 方法一律用点号。FFI 缓冲区使用 Lua 的冒号语法。

### 常用模块

| 模块 | 常用方法与约定 |
| --- | --- |
| `user` 和 `friends` | `getSteamID()`、`isLoggedOn()`、`getPersonaName()`、`getFriendCount(flags?)`、`getFriendByIndex(i, flags?)`。默认查询直接好友，Valve 索引从 0 开始。 |
| `stats` 和 `achievements` | 先调 `stats.requestCurrent()` 并等 `UserStatsReceived_t`。`stats.request(id?)` 也能等待指定用户的统计请求。`getInt`、`getFloat`、`achievements.get(name)` 读取当前玩家的数据。成就未达成返回 `false`，读取失败返回 `null` 或 `nil`。`setInt`、`setFloat`、`unlock` 和 `clear` 后由游戏显式调用 `stats.store()`。 |
| `leaderboards` | `find(name)` 返回含 `handle`、`name`、`entries` 的对象，未找到时返回空值。`download(handle, first, last, mode?)` 默认取全球前十，返回 `LeaderboardEntry_t` 数组。`upload(handle, score, method?)` 默认保留最佳成绩。额外分数详情走原始接口。 |
| `cloud` | `list`、`exists`、`read`、`write`、`delete`。TS 数据是 `Uint8Array`，Lua 是二进制字符串。空文件与缺失文件有区别。同步读写封装限制为 16 MiB，按字节跨 FFI 复制。较大数据宜使用分块接口或游戏原生插件。 |
| `ugc` | `subscribedItems()`、`getItemState(id)`、`queryDetails(ids)`。批量查询自动释放请求，单批上限 1,000 项。兼容入口 `requestDetails(id, maxAgeSeconds?)` 使用 Valve 旧版单项请求。 |
| `matchmaking` | `list()`、`create(type, maxMembers)`、`join(id)`、`leave(id)`、`members(id)`、`getData`、`setData`。先通过 `raw.ISteamMatchmaking` 添加搜索条件，同一时间只保留一个大厅列表请求。 |
| `networking` | `sendMessage(peer, data, flags?, channel?)`、`acceptSession(peer)`、`receiveMessage(channel?)`、`sendConnection`、`receiveConnection`、`receiveGroup`。接收需要适配器，返回已复制的 `data`、`peer`、`connection`、`channel`、`flags`，自动释放原生消息。`sockets`、`messages` 暴露相应原始接口。另有旧版 `sendP2P`、`receiveP2P`。 |
| `input` | `init(explicit?)`、`controllers`、`actionSet`、`activate`、`digitalHandle`、`analogHandle`、`digital`、`analog`、`motion`。显式更新模式下每帧调用 `input.runFrame()`。用完先调 `input.shutdown()`。 |
| `apps` 和 `overlay` | `isSubscribed`、`isSubscribedApp`、`isDlcInstalled`、`listDlc`、`language`、`overlay.isEnabled`、`open`、`store`、`web`、`invite`。 |
| `inventory` | `requestAll()` 返回结果句柄。等 `status(handle)` 变成 `Steam.enums.EResult.k_EResultOK` 再调 `items(handle)`。无论是否成功，都要调用一次 `destroy(handle)`。 |

TS 使用 `bigint` 表示所有 64 位整数。Lua 的 `uint64` 输出为十进制字符串，输入可用非负 Lua 整数或十进制字符串。不要把 SteamID 转为 JS `number` 或 Lua 浮点数。枚举和常量分别在 `Steam.enums`、`Steam.constants` 中。脚本数组遵循各语言惯例。

### 生命周期和异步

- 进程中由一个主游戏 VM 管理 Steam，每个会话选择客户端或服务器。`Steam.isRunning()` 可检查客户端。游戏按需要在初始化前显式调用 `Steam.restartAppIfNecessary(appId)`，返回真时结束当前进程，交给 Steam 重启。示例不触发重启。
- `init` 在 Steam 拒绝启动时返回 `false`。缺失 FFI、未找到 DLL、重复初始化和 AppID 不匹配会抛出错误。服务器传 `server = {ip, gamePort, queryPort, mode, version}` 对应 Steamworks 1.57 的 `SteamGameServer_Init`，用 `Steam.raw.ISteamGameServer` 等操作。没有自动登录服务器。
- 每帧在主线程调用一次 `Steam.update(dt)`，传入秒数。SDK 使用手动分发，每帧最多取 256 条广播。不要同时使用其他 Steam 回调泵。`init` 的 `timeout` 默认 30 秒，按传入的时间累计。停止更新时也停止轮询。
- TS 等待 Promise，Lua 给异步调用追加 `function(result, err) ... end`。原始 API 返回的异步句柄可以传给 TS 的 `Steam.awaitCall(handle, "UserStatsReceived_t", timeout?)` 或 Lua 的 `Steam.awaitCall(handle, "UserStatsReceived_t", done, timeout?)`。同一个句柄只登记一次。请求完成后仍需检查 `m_eResult` 等业务字段。超时只停止本地等待。
- `Steam.on("UserStatsReceived_t", handler)` 返回取消监听的函数。处理器收到 `name`、`id`、`size`。启用 `bridge` 后还有 `data`。普通异步调用的返回数据不依赖适配器。`shutdown()` 释放会话资源并通知未完成请求。在更新和回调之外调用。
- 用 `Steam.memory.using(bytes, fn)` 临时分配清零缓冲区，回调同步结束即释放。`sizeOf`、`decode`、`bytes`、`write`、`text` 按实测字节布局工作。原生 API 如需在调用结束后保留内存，要显式 `alloc` 并持有引用，直到允许释放时用 `buffer.free()` 或 `buffer:Free()`。原生函数不检查调用方缓冲区大小，使用 `raw` 时由游戏负责容量和所有权。

## 可选原生适配器

在有 Visual Studio C++ 工具链的机器上，从仓库根目录执行。变量指向包含 `public/steam` 和 `redistributable_bin` 的 SDK 根目录。

```powershell
$sdk = "C:\Steamworks\sdk"
cmake -S native -B build/native -A x64 "-DSTEAMWORKS_SDK=$sdk"
cmake --build build/native --config Release
```

复制 `build/native/Release/urhox_steam.dll` 至 `Native/`，与 `steam_api64.dll` 放在一起。初始化时 TS 用 `Steam.init({ appId: 480, bridge: true })`，Lua 用 `Steam.init({appId = 480, bridge = true})`。适配器处理结构体按值传递，在事件有效期内复制广播数据，读取并释放现代网络消息。

## 覆盖边界

- 1.57 元数据中 35 个接口的 925 个方法和 66 个结构体辅助函数均有双语声明。981 个可直接绑定到 Valve DLL，另外 10 个经适配器转换。完整声明反映可绑定范围，业务测试覆盖范围见下文。
- 带原生函数指针的 10 个方法需要真正的原生回调，不能传入 Lua 或 JS 函数。需要外部 C++ 响应对象的接口也不会由脚本凭空创建。可用 `Steam.on` 的通知应优先走手动分发。
- 217 个回调都有布局。解码器跳过借用指针，包括 HTML Surface 的图像和文本指针。两个只在公开头文件中前向声明的记录需要外部实现。具体名字见[清单](COVERAGE.md)。更换 SDK 版本、操作系统、CPU 或打包方式前须重新核对 ABI。当前未验证 Linux、macOS 和其他 Steamworks 版本。

## 构建、再生成和测试

`typescript/generated.ts`、`lua/steamworks/generated.lua`、`lua/steamworks/types.lua` 和 `COVERAGE.md` 是生成结果。使用 Python 3.10+ 和目标为 `x86_64-pc-windows-msvc` 的 Clang。一般游戏直接使用已生成的文件。

```powershell
python tools/measure.py $sdk --compiler clang++ --check
python tools/generate.py $sdk --check
python tools/verify.py $sdk --compiler clang++
tsc -p tsconfig.json
```

`measure.py` 从头文件实测而非推测结构体大小和字段偏移。`verify.py` 将平铺函数和适配器声明交给 C++ 编译器做签名检查。更新 SDK 时，先核对版本兼容性，再依次去掉前两个命令的 `--check` 以重新测量、生成，复核差异并重建适配器。不要混用不同版本的元数据和 DLL。

```powershell
$runtime = "C:\UrhoX\bin\UrhoXRuntime.exe"
$esbuild = "C:\Tools\esbuild.exe"
python tools/run.py --runtime $runtime --esbuild $esbuild
python tools/run.py --runtime $runtime --esbuild $esbuild --live --sdk $sdk
python tools/run.py --runtime $runtime --esbuild $esbuild --live --sdk $sdk --bridge build/native/Release/urhox_steam.dll
python tools/run.py --runtime $runtime --esbuild $esbuild --live --sdk $sdk --example
```

默认测试只替换 Steam DLL 的调用，仍使用真实 Runtime 和 FFI 内存。覆盖初始化回滚、乱序完成、超时、I/O 错误、取消、资源回收、成就状态、库存数组和二进制读写。

`--live` 在临时目录运行两个脚本，要求 Steam 已登录。使用 AppID 480 读取账号状态、好友数量、应用信息、成就、统计、订阅列表、排行榜、在线人数和通知。启用适配器时额外验证广播内容及进程内连接对的二进制收发。测试不写云文件、不提交成绩、不解锁成就，也不向其他玩家发消息。`--example` 单独验证两个入门示例。网络较慢时可提高 `--timeout` 的运行秒数。

## 许可证

本仓库的 UrhoX Steamworks 绑定、适配器、工具和示例采用 [MIT 许可证](LICENSE)。分发本项目代码时，请保留版权和许可声明。

本项目的 MIT 许可证不涵盖 Valve 的 Steamworks SDK、头文件或运行库。请按照 Valve 的许可条款获取和使用这些文件。
