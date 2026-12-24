# dsh-aliyun-student-coupon

**一个插件，自动适配两处界面**：

- **DSH Go 手机 App**：输入框上方的状态条（`学生券 ¥206.90 剩341天`）、点开的面板、
  胶囊「刷新阿里云券」「录入 AK」。
- **DSH 网页版 / 桌面版**：左侧栏最下面的「阿里云学生券」卡片，带粘贴框和
  「从剪贴板粘贴」按钮。

数据都来自阿里云 BSS OpenAPI 只读接口（`DescribeCoupon` 优先，`QueryCashCoupons` 回退）。
AccessKey 只保存在本机 `~/.dsh/aliyun-coupon.json`，浏览器拿不到。

> 以前单独的网页版包 `dsh-aliyun-student-coupon-web` 已经合并进这个包，可以卸载它。

## 安装

- **手机 DSH Go**：`设置 › 插件 › 插件市场` 搜 `dsh-aliyun-student-coupon`；
  也可以「从本地导入」`.tgz`，或在主机命令行执行
  `dsh plugin --profile web add dsh-aliyun-student-coupon`。
- **电脑 DSH（网页版 / 桌面版）**：插件页 → 添加插件 → 填
  `dsh-aliyun-student-coupon`（安装源 npm 官方源）→ 安装 → 刷新页面。

## 绑定步骤（一共 3 步）

> 已经有能用的 RAM 用户、也知道它的 AccessKey？直接跳到 **第 2 步**。

### 第 1 步：创建一个只读 RAM 用户，拿到 AccessKey

1. 电脑浏览器打开 **https://ram.console.aliyun.com/users**，登录你的阿里云账号。
2. 点 **「创建用户」**。
3. 在「**用户信息**」这一块填：
   - **登录名称**（必填）：在输入框最前面、`@` 的前面填一个名字，比如 `dsh-coupon`。
     后面那串 `@xxxx.onaliyun.com` 是账号默认域，**不用改**。
   - 显示名称、安全手机、安全邮箱：可以留空。
   - 「+ 添加用户」**不用点**（那是再建第二个用户用的）。
4. 往下「**访问配置**」这一块：
   - **不要勾**「使用控制台访问」
   - **勾上**「使用永久 AccessKey 访问」
   - 勾上之后出现的 **「我确认必须创建 AccessKey」** 也勾上
   - 点 **「确定」**，按提示完成安全验证（短信验证码等）
5. 页面会显示两行 **AccessKey 信息**：**AccessKey ID**（`LTAI` 开头）和
   **AccessKey Secret**（**只显示这一次**）。把两行一起选中复制。
   *没看到弹窗？回用户列表 → 点该用户名 →「凭证管理」→「创建 AccessKey」。*
6. **给这个用户授权**（不授权会提示没有读取权限）：
   - 回用户列表，点刚创建的用户名 → 顶部「**权限管理**」→ **「新增授权」**
   - 搜索并勾选系统策略 **`AliyunBSSReadOnlyAccess`** → 确定，等约 1 分钟生效
   - 搜不到这个策略时，新建自定义策略（内容如下），再回来授权：

     ```json
     {
       "Version": "1",
       "Statement": [
         { "Effect": "Allow", "Action": ["bss:DescribeCoupon", "bss:DescribeCoupons"], "Resource": ["*"] }
       ]
     }
     ```

> 不要用阿里云主账号自己的 AccessKey。为插件单独建一个只读 RAM 用户，以后要停用直接删掉它。

### 第 2 步：录入 AccessKey（在你用的那一边操作）

**手机（DSH Go）**：

- 第 1 步复制的两行留在剪贴板里 → 回到 App 的对话页 → 点输入框上方的胶囊 **「录入 AK」**。
- 插件会自动识别并保存，然后立刻查询。

**电脑（DSH 网页版 / 桌面版）**：

- 回到 DSH，左侧栏最下面有一张 **「阿里云学生券」** 的卡片。
- 还没绑定时，卡片里有粘贴框和两个按钮：
  - **「从剪贴板粘贴」**：自动读你刚才复制的内容并识别
  - 或者把内容**粘进输入框**，再点 **「保存并绑定」**
- 浏览器弹出「允许读取剪贴板」时点 **允许**。

两边识别的内容**格式随意**：带 `AccessKey ID:` / `AccessKey Secret:` 标签的两行、
两行纯文本、JSON 都能识别，不用自己拼格式。

### 第 3 步：成功了

**手机**：输入框上方的状态条显示 `学生券 ¥2xx.xx 剩xxx天`；点开面板能看到面值、已用、
剩余、到期、下次可领和每张券的明细。

**电脑**：侧栏页脚卡片显示 `阿里云学生券  ¥2xx.xx`，下方是已用进度条、
`面值 ¥300.00 · 已用 ¥xx.xx`、`到期 2027-11-29（剩 xxx 天）`、`下次可领 2027-11-29 之后`。

> 如果卡片/面板提示错误：手机上再点一次「录入 AK」；电脑上点卡片下方的
> **「重新绑定 AccessKey」**，粘贴新内容即可。

---

## 没成功？对照这里

| 看到什么 | 怎么办 |
| --- | --- |
| 手机没出现状态条 | 插件页确认 `dsh-aliyun-student-coupon` 已启用；改过代码/更新后在「引擎」页重启引擎 |
| 电脑左侧没有卡片 | 插件页确认已启用，再按 `F5` 刷新页面 |
| 想找创建用户/授权页面 | 打开 https://ram.console.aliyun.com/users → 「创建用户」；授权在用户详情的「权限管理」标签里 |
| 「没识别出 AccessKey」 | 确认复制的内容里有 `LTAI…` 开头的 ID 和 30 位左右的 Secret，重新复制一次再试 |
| 「从剪贴板读取失败」 | 允许剪贴板权限；或用电脑卡片里的输入框直接粘贴 |
| 「AccessKey 格式不正确」 | ID 或 Secret 没复制全；重新复制 |
| 「AccessKey ID 不存在」 | ID 复制错了，重新从 RAM 控制台复制 |
| 「AccessKey Secret 不正确」 | Secret 复制错了或不全，重新创建一个 AccessKey 再试 |
| 「没有读取优惠券的权限」 | 按第 1 步第 6 点给这个 RAM 用户授权 `AliyunBSSReadOnlyAccess`，等 1 分钟后刷新 |
| 「连不上阿里云」 | 检查网络，稍后再刷新 |
| 「这个账号下没查到优惠券」 | 确认用的账号是领过 300 元学生券的那个 |

---

## 其他

- 自动刷新：手机状态条每分钟重算剩余天数，数据每 10 分钟自动刷新一次；
  电脑卡片所在页面开着时每 60 秒取一次（10 分钟内不重复请求阿里云）。
  可用插件配置 `refreshMinutes` 调整（1–1440 分钟，默认 10）。
- 配置文件：`~/.dsh/aliyun-coupon.json`（Windows：`C:\Users\<你的用户名>\.dsh\aliyun-coupon.json`），
  手机和电脑各自一份；两边用同一个只读用户的 AccessKey 就行。
- 也可手动写这个文件（手机电脑通用）：

  ```json
  {
    "akId": "LTAI…",
    "akSecret": "…"
  }
  ```

  写完在手机点一次「刷新阿里云券」/ 电脑点一下卡片即可，不用重启。
- 临时凭据（STS）：剪贴板/输入框内容里带 `stsToken` 能识别，或文件里加 `"stsToken": "…"`。
- 凭据只保存本机，浏览器只拿到金额和掩码后的 AccessKey ID；缓存
  `~/.dsh/aliyun-coupon-cache.json` 不含凭据。
- 卸载：插件页卸载，或 `dsh plugin --profile web remove dsh-aliyun-student-coupon`。
