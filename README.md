# 1516软件教练

跟着一张工单，做出团队能用的售后回访应用。主管决定谁能转交、怎样算解决、多久提醒一次。员工登录后直接处理待办。整个过程在浏览器里完成，无需编写代码。

[双人试用手册](docs/pilot.md) · [官网产品页](https://www.1516.cloud/products/devteacher)

![教练问“收到了，明天试”能否结单，右边的演练区展示这次选择对员工的影响](docs/rehearsal.png)

## 第一次试用

1. **先试一张单。** 选择「先用示例」，或讲一次漏回访的经历。也可以在浏览器本地读取脱敏 CSV 的首条记录。表格和演练工单不会变成正式工单。
2. **做一次判断。** 试着允许“收到待试”结单，再把客户反馈切到“未解决”。即使选择较宽松的规则，这张单也要继续跟进。切换同事和主管的视角，确认谁能看、谁能转交。
3. **交给团队。** 选择提醒时间，创建工作区，逐条确认七个样例后发布。到「团队与说明」生成一次性邀请码，用无痕窗口加入团队，登记第一张正式工单。
4. **第二次改规则。** 把 48 小时改成 24 小时，先看哪些单会受影响，再决定是否调整在途工单。可从发布记录取回旧规则，重新验收为新版。已登记工单和处理历史都会保留。

当前试点只支持售后回访、一个可命名的附加字段和预设的权限与结单选项。教练采用规则引导，经历由用户补充确认，未接入大语言模型。时间按自然小时计算，提醒显示在站内。发布后，团队成员在同一个服务里使用应用。

## 在本机启动

准备 Git、Rust 1.85 或更新版本、Cargo 和 C 编译工具链。SQLite 随程序编译，网页资源内嵌在可执行文件中。

```sh
git clone https://github.com/1516Cloudy/1516DevTeacher.git
cd 1516DevTeacher
cargo run --locked
```

打开 [本机工作区](http://127.0.0.1:1519/)。无需账号即可演练。第一次创建团队的人是主管，成员通过 24 小时内有效的一次性邀请码注册。用户名在同一服务内唯一，每个账号属于一个团队。主管可在「团队与说明」交接权限，交接后旧邀请码失效。按 `Ctrl+C` 停止服务。

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `BIND_ADDR` | `127.0.0.1:1519` | HTTP 监听地址，默认只允许本机访问 |
| `DATA_DIR` | `data` | 持久化目录，含 `teacher.sqlite3` 及其运行时文件 |
| `HTTPS_ONLY` | 未设置 | 设为 `1` 后会话 Cookie 带 `Secure`，非回环监听必须开启 |

**团队试点**建议限制在受控网络。保留回环监听，在 HTTPS 反向代理后设置 `HTTPS_ONLY=1`。该选项只控制 Cookie，TLS 由代理终止。为登录和注册设置速率限制，限制工作区入口并保护数据目录。当前任何能访问服务的人都能新建独立团队。会话有效期为 7 天。官网用于产品展示，账号和工单由各自部署的工作区管理。

## 构建与验证

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --release --locked
```

运行 `target/release/devteacher` 即可启动优化构建。切换工作目录时请显式指定 `DATA_DIR`。测试使用独立临时数据库，覆盖登录、邀请、交接、团队隔离、工单权限、样例确认、提醒去重、规则恢复和 CSV 导出。

## 备份与恢复演练

在项目根目录使用 SQLite 命令行工具。以下示例适用于默认数据路径和类 Unix 系统，每次创建独立目录。在线备份包含账号、历史及业务数据，请把备份安全转存到受保护的存储。

```sh
set -e
umask 077
test -f data/teacher.sqlite3
backup=$(mktemp -d)
sqlite3 data/teacher.sqlite3 ".backup '$backup/snapshot.sqlite3'"
echo "$backup/snapshot.sqlite3"
restore=$(mktemp -d)
sqlite3 "$restore/teacher.sqlite3" ".restore '$backup/snapshot.sqlite3'"
sqlite3 "$restore/teacher.sqlite3" 'DELETE FROM sessions; DELETE FROM invites; PRAGMA integrity_check; PRAGMA foreign_key_check;'
DATA_DIR="$restore" BIND_ADDR=127.0.0.1:1521 cargo run --locked
```

检查结果应仅显示 `ok`。恢复副本已清除旧会话和邀请码，在 [独立验证地址](http://127.0.0.1:1521/) 用两个账号重新登录，对照成员、版本、工单、提醒和处理记录。确认备份时间之后的变更已处理，再安排停写与切换。保留原数据目录以便回退。
