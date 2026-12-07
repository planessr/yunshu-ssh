# 安卓客户端

原生 WebView 外壳 + Java/JSch SSH 实现，不使用 Capacitor，APK 体积约 300KB（不含系统 WebView）。

## 构建

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/android-sdk
./gradlew assembleRelease
```

需要 SDK Platform 34 与 Build Tools 34.0.0。

## 签名

`keys/yunshu-release.jks` 不提交到仓库（`.gitignore` 已排除）。首次构建需自行生成：

```bash
keytool -genkeypair -keystore keys/yunshu-release.jks -alias yunshu \
  -keyalg RSA -keysize 2048 -validity 10950 \
  -dname "CN=Yunshu SSH, O=Yunshu, C=CN"
```

然后用 `zipalign` + `apksigner` 签名。升级安装必须使用同一把密钥，请自行备份。

## 实现要点

- `MainActivity`：全屏 WebView，开启 DOM Storage，处理文件选择器（上传用）与返回键。
- `SshBridge`：JSch 会话、ChannelShell/ChannelExec（tmux）、ChannelSftp；所有阻塞操作跑在线程池，结果通过 `window.__yunshuEmit` 回传。
- 下载：Android 10+ 走 MediaStore 存入系统“下载”，低版本存到应用外部目录。

## 已知限制

- 未做主机指纹校验。
- 横屏/平板布局沿用手机布局。
