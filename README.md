# dsh-aliyun-student-coupon

dsh-go 手机原生插件：显示阿里云 **300 元学生认证优惠券（抵扣金）** 的余额、已用额度、到期天数、下次可领时间，以及账号下每张券的明细。

## 安装

- **插件市场**：在 App 的 `设置 › 插件 › 插件市场` 搜 `dsh-aliyun-student-coupon`。
- **从本地导入（Android）**：把同目录的 `dsh-aliyun-student-coupon-0.1.0.tgz` 发到手机，在 `设置 › 插件 › 已安装 › 从本地导入` 选择它。
- **命令行**：`dsh plugin --profile web add dsh-aliyun-student-coupon`（npm 发布后）或 `dsh plugin --profile web add ./dsh-aliyun-student-coupon-0.1.0.tgz`。

装好后每个使用者填自己的 AccessKey，见下面「配置 AccessKey」。

## 在哪看

- **输入框上方的状态条**：`学生券 ¥186.50 剩23天`，点一下打开面板。没有可用数据时显示 `阿里云券 未配置` / `阿里云券 读取失败`。
- **面板**（对话详情页「插件」页签、聊天页「插件」弹层、全部功能里都有一项「阿里云学生券」）：余额、进度条、面值/已用/剩余/到期、下次可领时间（上张券到期后可再领）、逐张券列表。
- **输入框上方胶囊**「刷新阿里云券」：立刻重新查询，带等待提示；「录入 AK」：读剪贴板里的 AccessKey JSON 并保存。

## 配置 AccessKey（一次）

插件只调用阿里云 BSS OpenAPI 的两个只读接口，需要在阿里云 RAM 控制台建一个**只读** RAM 用户并拿到永久 AccessKey。

1. 打开 <https://ram.console.aliyun.com/users> → 创建用户 → 勾选「使用永久 AccessKey 访问」。
2. 授权只读权限，自定义策略（策略名随意）：

   ```json
   {
     "Version": "1",
     "Statement": [
       { "Effect": "Allow", "Action": ["bss:DescribeCoupon", "bss:DescribeCoupons"], "Resource": ["*"] }
     ]
   }
   ```

   嫌麻烦也可以直接挂系统策略 `AliyunBSSReadOnlyAccess`。
3. 回到 App 点输入框上方的胶囊 **「录入 AK」**。剪贴板里放下面任意一种内容都能识别并自动保存（不需要手动建文件）：

   - RAM 控制台里复制的两行原文（带 `AccessKey ID:` / `AccessKey Secret:` 标签）
   - 两行纯文本：上面是 ID，下面是 Secret
   - 或者这段 JSON：

     ```json
     {"akId":"LTAI5t…","akSecret":"…"}
     ```

   也可以手写配置文件 `~/.dsh/aliyun-coupon.json`：

   ```json
   {
     "akId": "LTAI5t…",
     "akSecret": "…"
   }
   ```

   若用临时凭据，可再加 `"stsToken": "…"`；可选 `"endpoint": "business.aliyuncs.com"`（只接受 `*.aliyuncs.com`）。

4. 回到 App，点一下状态条/胶囊「刷新阿里云券」。

也可以用环境变量（引擎进程可读时）：`ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET`、`ALIBABA_CLOUD_SECURITY_TOKEN`、`ALIYUN_BSS_ENDPOINT`。

## 数据与安全

- 首选 `DescribeCoupon`（2023-09-30，ACS3-HMAC-SHA256 签名）；返回为空或失败时回退 `QueryCashCoupons`（2017-12-14，RPC HMAC-SHA1 签名）。
- 凭据只在本机引擎里用于签名，不会出现在视图、清单或日志里；视图里只显示掩码后的 AccessKey ID（如 `LTAI5t…7d8f`）。
- 自动刷新间隔 10 分钟（状态条每分钟重算一次剩余天数）；结果缓存在 `~/.dsh/aliyun-coupon-cache.json`（不含凭据）。
- 识别 300 元学生券的规则：面值 ≈ 300 元优先，其次备注/类型名里带「学生 / 高校 / 校园 / 云工开物 / student / campus / edu」。找不到时显示当前全部可用券并提示。

## 卸载

```sh
dsh plugin --profile web remove dsh-aliyun-student-coupon
rm -rf ~/.dsh/dsh-go/plugins/dsh-aliyun-student-coupon
```
