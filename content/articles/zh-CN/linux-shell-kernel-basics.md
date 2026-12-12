---
title: 从一条命令开始：Linux、shell 和内核到底谁在干活
description: 从敲下 claude 开始，弄清终端、Shell 和内核各自做什么，再看 Agent Runtime 如何用标准输入输出通信、如何处理进程超时。
contentType: article
pubDate: 2026-12-08T12:00:00+08:00
slug: linux-shell-kernel-basics
tags: [学习笔记, Linux, shell, 操作系统, Agent]
llmSummary: 一篇面向 Agent 开发者的计算机基础笔记。用 claude 和 grep 命令解释终端、Shell、内核、PATH 和系统调用，再用 Node.js 的 spawn 说明 Runtime 如何通过文件描述符和标准输入输出与外部 Agent 通信。文章也讨论了超时后的进程组清理、Markdown 项目指令与 Linux 路径。
---

学习 agent、不断推进并构建自己的 agent 项目，但越来越觉得计算机基础还很欠缺，现在来补一补。主要参考 X 上[纳米 AI](https://x.com/antiAIvo)的文章，讲得很好，强烈推荐：[第一篇](https://x.com/antiAIvo/status/2128477460631285892)、[第二篇](https://x.com/antiAIvo/status/2130265137064083708)。

## agent 和 Linux 到底什么关系

Agent 要搜索代码、修改文件、运行测试，最终都要用到操作系统提供的进程、文件和权限。Harness 把这些能力包装成模型能调用的工具，例如 `bash` 和 `grep`。Runtime 则负责启动程序、收发数据、设置超时和清理进程，也可以借助操作系统的隔离机制约束程序能访问哪些文件和资源。

很多 Agent 的执行环境是 Linux 容器、云主机或 CI。理解一条命令在 Linux 上是怎么跑起来的，就能看明白这些工具背后的执行过程。想先看 Runtime 怎么发任务，可以跳到[第三节「进程通信」](#三agent-runtime-如何通过-linux-进程通信)。

## 一、终端、Shell 和内核各管什么

### Linux 是什么

严格来说，**Linux 是内核**。平时安装的 Ubuntu 等 Linux 发行版，还打包了 Shell、包管理器和基础命令这些用户态软件，组成一套可以直接使用的系统。

在 Windows 上常见的是 cmd 和 PowerShell，在 macOS 上常见的是 zsh，在 Linux 上则经常遇到 Bash。这些都是可以更换的 Shell。我自己的项目在 Windows 上用 Git Bash，路径通常写成 `/d/pi-agent`。在按默认方式挂载 Windows 磁盘的 WSL 里，同一个位置通常写成 `/mnt/d/pi-agent`。

### 终端、Shell、内核

| 角色 | 做什么 |
| --- | --- |
| 终端 | 接收键盘输入，显示程序输出。 |
| Shell | 解析命令、查找程序、启动进程，处理管道和重定向。 |
| 内核 | 管理进程、内存、文件系统、权限、设备和网络。 |

在终端里输入 `ls` 时，Shell 找到并启动 `ls`。程序要读取目录时，通过**系统调用**向内核发出请求，然后自己把返回的数据排成你看到的列表。`cd` 由 Shell 自己执行，因为它要改变的是当前 Shell 的工作目录。

## 二、从一条命令到一个进程

### 敲下一条命令，发生了什么

以在 Bash 里输入 `claude` 为例，假设这个名字指向一个外部程序。

1. **终端交给 Shell。** Bash 接收这行输入，解析程序名和参数。
2. **Bash 按 `PATH` 查找。** 它依次检查环境变量里列出的目录，找到可执行的 `claude`。例如在 `/usr/local/bin` 找到入口文件。
3. **内核加载程序。** 如果入口是一个以 `#!/usr/bin/env node` 开头的脚本，内核按这行说明（shebang）启动 `env`，再由 `env` 查找 Node.js，交给 Node.js 执行脚本。
4. **程序开始工作。** 新启动的 Claude Code 读取配置、发起网络请求，并把界面输出到终端。

用 `printf '%s\n' "$PATH"` 可以看当前的搜索顺序。Linux 上的 `PATH` 用冒号隔开，比如 `/usr/local/bin:/usr/bin:/bin`，越靠前的目录越先被搜索。

### read、grep、write 不在同一层

| 层级 | 例子 |
| --- | --- |
| Shell 内置命令 | `cd`、`read`、`export` |
| 独立程序 | `grep`、`ls`、`git` |
| 系统调用 | `open()`、`read()`、`write()`、`execve()` |

`grep` 会自己判断哪一行匹配。它向内核请求读取文件，把读到的字节拿到自己的内存里搜索，再把结果写出去。Shell 内置的 `read` 和系统调用 `read()` 刚好同名，前者可以把一行输入读进 Shell 变量，后者可以从文件描述符读取字节。

在 Bash 中可以用 `type cd` 和 `type grep` 看命令会怎样解析。如果 `grep` 被别名覆盖了，`type -a grep` 还能列出同名的其他入口。

### 为什么 agent 都带一个 bash 工具

几乎所有 coding agent 都挂一个叫 `bash` 或 `shell` 的工具，让模型能执行命令。为什么是 bash 而不是 PowerShell 或者别的东西，原因大致有五个。

1. 目标环境本来就是 Unix。agent 干活的地方大多是服务器、CI、Docker 容器，这些机器默认的 shell 就是 bash，用它最省事。

2. 工具链是 Unix 那套。git、grep、sed、find、curl、make 全是 Unix 出身，在 bash 里天然能互相配合。

3. 组合能力。一行命令就能先搜文件，再从结果里取前 20 行：

```bash
grep -r error src | head -n 20
```

换成给模型一堆原子 API，要写十几行还容易错，管道、重定向和 `&&` 让一行命令能表达一整个流程。

4. 语料。这一条我觉得最关键。GitHub 上、文档里、Stack Overflow 上，bash 的例子远比 PowerShell 多，模型对它的熟练度自然最高，而这是个正反馈——越好用越多人写，越多人写模型越熟。

5. 统一抽象。不管项目是 Node、Python 还是 Rust，都能用同一套 bash 命令去装依赖、跑测试、打包，agent 只需要会一种 shell。

代价也有：bash 在 Windows 上语法不通，复杂脚本的跨平台性差，出错处理也弱（默认出错不停），所以有些工具会改用 PowerShell 或者干脆直接调 API。我自己的项目在 Windows 上跑的时候，执行器用的就是 Git Bash，所以路径都长成 `/d/pi-agent` 这种样子。

有些 agent 除了 bash，还单独给一个搜索工具。这两者最终跑的是同一个程序，差别在谁调、怎么调，三个实际考虑：

- 输出更好用。命令行 grep 输出的 `文件:行号:内容` 是给人看的，专门工具可以直接返回带行号、按文件分组的结构化结果，省得模型再解析文本。
- 更快更稳。内部通常用 ripgrep，自动跳过 `.gitignore` 里的文件和二进制文件，对大仓库更友好。
- 更可控。搜索工具是只读的，不可能被诱导去执行别的命令；而 bash 是万能通道，给了就有执行任意命令的能力。用窄工具能收窄风险面。

所以 agent 的工具没有创造新能力，只是把已有的命令包成了更顺手、更安全的接口。

## 三、Agent Runtime 如何通过 Linux 进程通信？

当 Runtime 以子进程的方式启动一个 Agent 时，两者各有自己的内存和 PID。Runtime 要给 Agent 发任务、读执行进度，就得使用进程间通信（IPC）。管道可以传递字节，任务和事件各自用什么格式，则由两端的协议约定。

### 标准输入、标准输出和标准错误

**文件描述符**（File Descriptor，简称 FD）是进程用来引用文件、终端、管道等对象的整数编号。从终端启动程序时，通常会继承这三个标准文件描述符。

| FD | 通道 | 用途 | 连接对象 |
| --- | --- | --- | --- |
| 0 | `stdin` | 读取输入 | 终端输入 |
| 1 | `stdout` | 写出结果 | 终端 |
| 2 | `stderr` | 写出诊断信息 | 终端 |

把结果和诊断分别放在 stdout、stderr，Shell 就可以将它们重定向到两个文件。

```bash
python main.py > output.log 2> error.log
```

`>` 是输出重定向：把本来要打印到屏幕上的内容，改写进一个文件。上面那行就是让正常输出进 `output.log`、报错进 `error.log`。它还有几个常见变体，`>>` 是追加而不是覆盖，`2>` 是指向 FD 2（stderr），`<` 反过来是把文件内容当作输入喂给程序。

要注意 `>` 和 `|` 不是一回事：`|` 把输出交给另一个命令继续处理，`>` 把输出落到文件里。另外它们都是 shell 的语法，不是程序自己的参数——直接调用 `python main.py` 不会解释 `>`，只有交给 shell 执行整行命令时它才生效。stderr 也常用来写警告、调试日志和其他诊断信息。

### 用 stdio 接上三个通道

Node.js 的 `spawn()` 用 `stdio` 数组配置子进程的标准流。三个位置依次对应 FD 0、1、2。下面借 Pi 演示通道怎么接，具体启动参数和消息格式要看选用的运行模式。

```js
import { spawn } from 'node:child_process'

const child = spawn('pi', [], {
  stdio: ['pipe', 'pipe', 'pipe'],
})
```

- `pipe` 让 Runtime 通过 Node.js 的流收发数据。
- `inherit` 让子进程沿用 Runtime 对应的标准流，例如直接把输出显示在同一个终端里。
- `ignore` 忽略对应通道。

Linux 管道是单向的。一次对话要用一条通道发任务、一条通道收事件，还可以用第三条单独接收诊断信息。下面的 `child.*` 都是 Runtime 一侧的流。

```text
任务  Runtime → child.stdin  → Agent（FD 0）
事件  Runtime ← child.stdout ← Agent（FD 1）
诊断  Runtime ← child.stderr ← Agent（FD 2）
```

## 四、Runtime 如何管理进程

为什么要分清一次性命令和常驻进程？因为在 agent sandbox 里，这两类都得管：一次性的要防止它跑太久，常驻的要记得收尾，不然沙箱里的进程越攒越多。

### 一次性命令和常驻进程

人需要终端，是因为这件事本质上是「持续接收输入」：敲一条，看结果，再敲下一条。中间那个 shell 不能退，退了就丢上下文（当前目录、变量、历史命令），所以人的 shell 是常驻的。

agent 反过来：命令是程序拼出来的，一条命令跑完拿输出就结束，没有「等下一句」这件事，所以大多数实现是开一个 shell 跑完就退，干净利落。当然也能做成常驻的交互式会话，但代价立刻体现出来：你得自己管这个进程的生命周期、超时和清理，还要处理「它到底还在不在」。

### 超时后要结束哪个进程？

差别就埋在这里：人杀一个命令，通常是先 Ctrl+C，信号发给整个前台进程组，一窝子连坐；而 agent 只能按 PID 杀，PID 只代表一个进程。

```js
import { spawn } from 'node:child_process'

// 启动一个 shell，在后台跑一个 100 秒的任务（& 代表丢到后台执行）
const child = spawn('sh', ['-c', 'sleep 100 &'])

setTimeout(() => {
  console.log('超时了，准备杀掉进程:', child.pid)
  child.kill('SIGKILL')
}, 2000)
```

这段代码的意图很清楚：两秒后杀掉那个以为要跑 100 秒的任务，但它实际只杀了 `sh` 自己。`sh` 早就把 `sleep` 派生出去了，那是一个独立的进程，有自己的 PID，不在这次 `kill` 的目标里，父进程死了，子进程继续跑完剩下 98 秒，最后被系统收走。这就是所谓的「孤儿进程」，它不是 bug，而是内核给进程的定义：`fork` 出来的子进程是一个新实体，只记着「我爸是谁」，没有「我爸死了我也得死」这条规则；Linux 上可以主动设置父死子亡，但那要额外申请，默认没有。

正确的杀法要围着「进程组」做，而不是单个 PID：

```js
const child = spawn('sh', ['-c', 'sleep 100'], { detached: true })
// 杀整个进程组（PID 前加负号）
process.kill(-child.pid, 'SIGKILL')
```

Windows 没有进程组这个概念，对应的是进程树，用 `taskkill /PID <PID> /T /F` 把整棵树拔掉。理解这件事的意义在于：agent 跑代码时，「给它设个超时、到点杀掉」这句话听起来很简单，落到实现上就是在跟内核的进程模型打交道，杀不对，你以为任务停了，实际上它还在后台占着 CPU、占着端口、写着你以为已经结束的文件。

## 五、Agent 如何找到并读取文件

### 为什么项目指令常用 Markdown

Claude Code 会读取 `CLAUDE.md` 等约定文件来获取项目指令。Markdown 是纯文本，人可以直接编辑，Agent 可以直接读取，Git 也能逐行显示改动。

我之前做 QQbot 的群文件解析时，一开始只支持 Markdown、纯文本和能提取文本的 PDF。遇到 `.docx`、`.xlsx` 就先存下来，靠文件名检索。以 `.docx` 为例，它通常是一个装着 XML 等文件的 ZIP 包，提取正文需要先解包，再解析文档结构。对项目指令这种以文字为主的内容，Markdown 省去了这一步。

### 路径

| 写法 | 从哪里找 |
| --- | --- |
| `/etc/hosts` | 从根目录 `/` 开始。 |
| `~/notes/a.md` | Shell 把开头的 `~` 展开成用户的家目录。 |
| `./a.md` | 从当前工作目录开始。 |
| `../b.md` | 从当前工作目录的上一级开始。 |
| `docs/c.md` | 从当前工作目录下的 `docs` 开始。 |

文件路径也是 Agent 工作区的一道边界。比如我要把写入范围限制在工作目录里，就得先看解析后的路径落在哪里。我之前写的小工具会先解析目标的父目录，再检查它是否还在工作区内，通过后才允许写入。

最后记一个常见约定。普通的 `ls` 会省略以点开头的名字，例如 `.gitignore` 和 `.env`，用 `ls -a` 可以列出它们。单独的 `.` 和 `..` 分别表示当前目录与上一级目录。

这篇先把一条命令从输入、启动、通信到退出串了一遍。接下来还是围绕 agent sandbox 往下挖，Linux 和操作系统这块会持续学下去，有新的收获接着写。
