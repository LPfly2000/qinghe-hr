# 青禾人事 · Android 2.1.0

[下载与校验](https://github.com/LPfly2000/qinghe-hr/releases/tag/v2.1.0) · [手机与工作台联动](https://github.com/LPfly2000/qinghe-hr/blob/v2.1.0/docs/手机与工作台联动.md) · [如何接着聊](https://github.com/LPfly2000/qinghe-hr/blob/v2.1.0/docs/连续对话.md) · [完整发行包](https://github.com/LPfly2000/qinghe-hr/releases/download/v2.1.0/QingheHR-2.1.0.zip)

本目录是可独立导入 Android Studio 的 Java 工程。应用提供原生站点连接、相机扫码、本机识图、系统文件选择与保存、页面加载与故障恢复。登录和日常业务由企业青禾服务的移动页面在系统 WebView 内提供。电脑、App 和浏览器使用同一份业务记录。App 需要网络和运行中的青禾 2.1 服务。

## 选哪一款

| 版本 | 包名 | 如何连接 |
| --- | --- | --- |
| [青禾体验 APK](https://github.com/LPfly2000/qinghe-hr/releases/download/v2.1.0/QingheHR-2.1.0-trial.apk) | `io.github.lpfly2000.qinghehr.trial` | 管理员在本机工作台「手机端」开启同网演示。同一可信 Wi-Fi 下扫码或粘贴完整配对链接，确认后选员工或主管。只限私网 IPv4、临时端口和一次性配对。HTTP 明文传输，仅测试虚构信息，入口最多开放 30 分钟 |
| [青禾人事 APK](https://github.com/LPfly2000/qinghe-hr/releases/download/v2.1.0/QingheHR-2.1.0-enterprise.apk) | `io.github.lpfly2000.qinghehr` | 由管理员配置正式 HTTPS 域名、证书、同机代理、`QH_SITE_ORIGIN` 和 `QH_SECURE_COOKIE=1`。扫码或输入地址，核对域名后用个人账号登录。禁用明文连接。站点根地址须和代理、管理员提供的二维码一致 |

手机使用 Android 8.0（API 26）或更高版本。请保持 Android System WebView 或 Chrome 为最新可用版本。两版使用不同包名和独立数据，可同时安装。下载 APK 后按系统提示安装，只使用自己信任的发布渠道。请遵守企业设备管理要求。

**连续对话** 从「今日 → 问青禾 → 进入对话」打开。顶栏可新建对话、切换历史和查看查询记忆。可按「昨天我缺卡了吗 → 那上周呢」试用，或从工作台打开同一账号的对话继续。办理补卡请先核对上班和下班时间。助手按本地规则办理可识别的事项，提交和审批均需本人确认。

**扫码和手动输入** 仅扫码或拍照时需要相机授权。拒绝后可从本机图片识别二维码或输入地址。连接确认页只显示来源。体验版不会把配对码写入站点偏好。不要转发或公开带配对码的链接和截图。

**退出与故障处理** 在「我的」退出登录，在顶部「连接管理」断开并清理本地登录状态。旧站点不可用时，连接页可忘记该站点。未提交的表单会丢失，已提交的记录仍在服务器。弱网下先查原单和进度。没有离线考勤补传、系统后台推送或人脸定位功能。

## 工程和接口

| 位置 | 负责内容 |
| --- | --- |
| `app/src/main/java/io/github/lpfly2000/qinghehr` | MainActivity、ConnectView、Endpoint、扫码与文件交互 |
| [手机 UI](https://github.com/LPfly2000/qinghe-hr/tree/v2.1.0/src/mobile) · [问青禾](https://github.com/LPfly2000/qinghe-hr/tree/v2.1.0/src/dispatch) | 工作台和 App 通过同一服务加载。修改表单、文案或对话行为时需要重新构建并部署服务 |
| [后端](https://github.com/LPfly2000/qinghe-hr/tree/v2.1.0/server) | 登录、业务身份、SQLite、审批、对话、一次性材料领取与审计。手机不直接访问数据库 |
| [对外 SDK 和接口](https://github.com/LPfly2000/qinghe-hr/tree/v2.1.0/sdk) | 供其他系统从服务端集成。不要把外部应用令牌放进 APK，也不要把手机登录凭据作为对外接口使用 |

- 连接前读取 `/mobile/manifest.webmanifest`。企业版另核对 `GET /api/info` 的 `demo=false` 与 `androidReady=true`，后者只在请求的 Origin 与企业站点一致时返回。正式站点须使用手机信任的证书和正确的 HTTPS 代理，短网址、登录跳转或证书错误无法替代站点根地址。
- 上传使用系统选择器或拍照。个人材料下载先申请短期单次票据，用户选择保存位置后再向同站点提交，服务端复核登录、权限和材料版本。支持 PNG、JPEG、PDF，单件上限 1 MiB。保存到用户目录的材料需自行保管，退出登录不会删除。过期或断网时重新申请并检查目标目录是否有空文件。
- 原生端检查协议、主机和端口，限制主页面导航，禁用 WebView 文件访问和混合内容。发布包关闭 WebView 调试与应用备份。请只连接企业确认的站点。设计参考 Android 的[网址校验](https://developer.android.com/privacy-and-security/risks/unsafe-uri-loading)和[WebView 文件处理](https://developer.android.com/privacy-and-security/risks/webview-unsafe-file-inclusion)。

## 本地构建

需要 JDK 17、Android SDK Platform 36 和 Build Tools 36.0.0。已随工程提交带发行包摘要的 Gradle 9.1.0 Wrapper。首次构建需要联网取得工具和库，设置好 `ANDROID_HOME` 或在本地 `local.properties` 指明 SDK。Windows 请使用 `gradlew.bat`。

```sh
# 在 Android 工程根目录运行
./gradlew testTrialDebugUnitTest testEnterpriseDebugUnitTest
./gradlew lintTrialRelease lintEnterpriseRelease
./gradlew assembleTrialDebug assembleEnterpriseDebug
```

调试包位于 `app/build/outputs/apk/{trial,enterprise}/debug/`，包名带 `.debug`。正式构建启用 R8，设置以下环境变量后运行 `./gradlew --no-daemon assembleTrialRelease assembleEnterpriseRelease`。未配置签名时产生的 unsigned 文件不能直接安装或分发。

| 环境变量 | 用途 |
| --- | --- |
| `QH_ANDROID_KEYSTORE` | 自有签名文件的绝对路径 |
| `QH_ANDROID_STORE_PASSWORD` | 签名库口令 |
| `QH_ANDROID_KEY_ALIAS` | 密钥别名，默认 qinghe |
| `QH_ANDROID_KEY_PASSWORD` | 单独的密钥口令，默认沿用库口令 |

发布产物在 `app/build/outputs/apk/{trial,enterprise}/release/`。请从受控环境注入签名信息，私钥和口令勿放进 Git 或共享压缩包。持续更新同一应用时应妥善备份原签名密钥，遵循 [Android 应用签名说明](https://developer.android.com/studio/publish/app-signing)。自行签名的定制版建议改包名，避免和已安装的发布版冲突。

## 验证下载

下载同一发布页中的安装包和 SHA256SUMS.txt。先比较文件摘要，再通过 Android Build Tools 校验 APK 签名。

```sh
shasum -a 256 QingheHR-2.1.0-*.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs QingheHR-2.1.0-enterprise.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs QingheHR-2.1.0-trial.apk
```

此版本两款官方 APK 的签名证书 SHA-256 均为 `f43b0d204f9b67b93dffb1cc057a559cccf54e134f1a22dc52add50079f88afd`。这是证书指纹，各文件的 SHA-256 值另见清单。

## 复验范围

Android 14 ARM64 模拟器上验证两款发布包的安装、启动、企业版无效证书拦截及体验版扫码图片配对、员工登录、收到提醒、提交补卡、审批回显。独立调试环境另外覆盖相机授权与拒绝、企业 HTTPS 登录、打卡、材料上传下载、重开对话和离线忘记站点。测试仅使用虚构资料。请在上线前用目标手机复验实景扫码、系统相机、企业网络、输入法、断网恢复和设备管理策略。
