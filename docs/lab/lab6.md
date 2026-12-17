# Lab 6: Inode-based File System

**实验周期：2 周。提交时间以 eLearning 对应作业为准。**

在 [Lab 4](./lab4.md) 中，我们知道怎样让设备读写一个扇区。在 [Lab 5](./lab5.md) 中，我们可以分配数据块，把多处修改放进同一个事务。现在，给你一个目录和一个文件名 `alice`，你能找到这个文件，并从偏移 6142 处写入 4 个字节吗？文件偏移从 0 开始。

这次实验要在块缓存之上实现 **inode 层**。你将用目录项把名字映射到 inode 号，再用 inode 把文件偏移映射到数据块。上面的 4 个字节恰好跨过直接块和间接块的分界，后面会用这个例子检查你的实现。

## 1. 实验准备

### 1.1 合并本次框架

在 [Lab 0 的 Ubuntu 环境](./lab0.md#_1-配置本地实验环境) 中打开原来的代码仓库，确认自己位于已完成的 `lab5-dev` 分支。使用 WSL2 时，继续把仓库放在 Linux 主目录下。

```shell
cd ~/os-course/OS-26Fall-FDU
git status
```

若有尚未提交的修改，先确认需要保存的文件，排除构建产物、磁盘镜像和测试日志后再提交。工作区干净时跳过这一步。

```shell
git add -A
git commit -m "Save lab5 work"
```

第一次开始 Lab 6 时，从课程仓库的 [`lab6` 分支](https://github.com/rfieldsy/OS-26Fall-FDU/tree/lab6) 创建工作分支，合并自己的 Lab 5 实现。

```shell
git fetch upstream
git switch -c lab6-dev upstream/lab6
git merge lab5-dev --no-edit
```

如有冲突，用 `git status` 找出冲突文件，逐处合并并去掉冲突标记。检查修改后执行以下命令。没有冲突时无需执行。

```shell
git add -A
git commit -m "Resolve lab6 merge conflicts"
```

以后回到实验时，在工作区干净的前提下执行 `git switch lab6-dev` 即可。请保留前面实验的内存管理、调度、信号量、VirtIO 驱动和块缓存实现。

### 1.2 合并后检查什么

| 位置 | 检查内容 |
| --- | --- |
| `src/fs/inode.h`、`inode.c` | 保留 `InodeTree` 接口、辅助函数和 14 处 TODO。 |
| `src/fs/cache.c`、`cache.h` | 保留自己在 Lab 5 实现的缓存、事务、日志恢复和位图分配。 |
| `src/fs/test/CMakeLists.txt` | 保留新启用的 `inode_test` 和原有的 `cache_test` 两个目标。 |
| `src/fs/test/mock/block_device.hpp` | 位图覆盖 `num_blocks` 个块，含元数据区。保留本次修正。 |

**建议先按第 5.1 节检查框架并编译一次。** 第一周可先完成分配、共享、同步和小文件读写，第二周再完成间接块、目录、回收和回归测试。

## 2. 从文件名找到数据块

### 2.1 一个名字，三种结构

假设目录 `fudan` 下有一个普通文件 `alice`。在这个目录中查找 `alice`，得到 inode 号 17。读文件时还需要知道它有多长、数据放在哪些块里。为此，框架将信息分成三部分。

| 结构 | 存放位置 | 在例子中的作用 |
| --- | --- | --- |
| `DirEntry` | 父目录的数据块 | 保存名字 `alice` 和编号 17。同一个文件可以有多个名字。 |
| `InodeEntry` | 磁盘的 inode 区 | 保存类型、链接数、字节数、直接块号和间接块号。这里没有文件名。 |
| `Inode` | 内存 | 用 `inode_no` 标识对象，`entry` 缓存磁盘记录，另有锁、引用计数、链表节点和 `valid`。 |

目录也是文件，类型为 `INODE_DIRECTORY`，内容按定长的 `DirEntry` 排列。普通文件的内容则由用户解释。本次只要求在**给定目录内查找一个名字**。从根目录逐段解析 `/fudan/alice`、管理文件描述符和接入控制台是后续实验的工作。

### 2.2 在磁盘上定位 inode

回顾 Lab 4 的 MBR 和 Lab 5 的磁盘布局。整盘 LBA 0 存放 MBR。进入第二分区后，文件系统重新从相对块 0 编号。课程的 `mkfs` 保留块 0，把超级块写到块 1，日志从块 2 开始。再往后依次是 inode 区、位图区和数据区。inode 区从 `inode_start` 开始，到 `bitmap_start` 之前结束。

`src/fs/defines.h` 规定每块 512 字节，每个 `InodeEntry` 占 64 字节，因此一块放 8 条记录。编号 0 保留，根目录编号 `ROOT_INODE_NO` 为 1，有效编号满足 `0 < inode_no < sblock->num_inodes`。**0 号槽仍占空间**，计算时直接使用编号。

```c
#include <fs/inode.h>

void lab6_location(const SuperBlock *sb, usize ino, usize *block_no, usize *slot) {
    *block_no = sb->inode_start + ino / INODE_PER_BLOCK;
    *slot = ino % INODE_PER_BLOCK;
}
```

上例假定编号有效，两个输出指针可写。Mock 的 `inode_start` 为 200。7 号在块 200 的槽 7，8 号在块 201 的槽 0，17 号在块 202 的槽 1，距块首 64 字节。实现时直接用 `inode.c` 的 `to_block_no` 和 `get_entry` 即可。更新同一块中的一条记录时要保留其他记录。

> [!important]
> `init_inodes(sblock, cache)` 已保存传入的超级块和块缓存。Lab 5 的调用示例使用全局对象 `bcache.acquire(...)`，这里应使用传入的指针 `cache->acquire(...)`。Mock 有自己的布局和设备。在 inode 层不要写死 200，不要加第二分区的起始 LBA，也不要直接调用 `virtio_blk_rw`。

### 2.3 文件偏移和一级间接块

文件偏移 `offset` 对应的字节位于逻辑块 `offset / BLOCK_SIZE`，块内偏移为 `offset % BLOCK_SIZE`。文件连续的两个逻辑块，在磁盘上可以相距很远。

- 逻辑块 0 到 11 由 `entry.addrs[0..11]` 直接给出数据块号，一共覆盖 6144 字节。
- 逻辑块 12 到 139 经 `entry.indirect` 找到索引块。用 `get_addrs` 取出其中的 `u32` 数组，再用逻辑块号减去 12 作为下标。一块可放 128 个块号。
- 一个文件最多有 140 个数据块，`INODE_MAX_BYTES` 为 71,680 字节。索引块只存块号，不计入文件长度。

回到 `alice`。假设原文件恰好长 6144 字节，最后一个直接块为 1102。从偏移 6142 写入 4 字节，写入范围是 `[6142, 6146)`。下图给出了写完后的状态，块号仅用于举例。

![目录项 alice 指向 17 号 inode，写入跨越直接块 1102 和经索引块 1350 找到的数据块 1091](/assets/lab6-inode.svg)

前 2 字节落在块 1102 的偏移 510、511。后 2 字节进入逻辑块 12，首次需要分配索引块 1350 和数据块 1091。将 1091 记入索引块的第 0 项，数据写在块 1091 的偏移 0、1。文件长度变为 6146 字节。

**联系 Lab 5。** 旧数据块、新数据块、索引块、位图和 inode 所在块的修改都要使用同一个 `OpContext`。若只写回了数据，文件长度或新块号没有同步，重启后会看到什么？

## 3. 实验任务

完成 `src/fs/inode.c` 中的 14 处 TODO。对外接口由 `src/fs/inode.h` 的 `InodeTree` 定义，通过 `inodes.get(...)` 等形式调用。`inode_map` 是内部辅助函数。保留框架中的断言和测试，以下按实现时需要解决的问题分组。

### 任务 1　分配和同步 inode

实现 `inode_alloc`、`inode_get`、`inode_lock`、`inode_sync` 和 `inode_unlock`。

**分配磁盘记录。** `inode_alloc(ctx, type)` 查找 `type == INODE_INVALID` 的可用槽位，初始化整条记录并设为指定类型，通过块缓存同步后返回 **inode 号**。旧槽位的其他字段可能是任意值，不能沿用旧的长度、链接数或块号。没有可用 inode 时按接口约定调用 `PANIC()`。分配 inode 和分配数据块是两个不同操作，空文件无需预分配数据块。

**取得内存引用。** 对同一编号重复调用 `get`，只要还有引用，就应找到同一个内存对象。若需新建对象，使用 [Lab 1](./lab1.md) 的 `kalloc` 和框架的 `init_inode` 完成初始化。`get` 增加引用，允许延迟读取磁盘记录。注意 `init_inodes` 已经调用 `inodes.get(ROOT_INODE_NO)` 来保存根目录引用。

**加锁和装入。** `lock` 获得该 inode 的睡眠锁，返回前保证 `entry` 可用。`unlock` 只释放锁。调用者读写 inode 元数据或文件内容时应持有这把锁。`sync` 的行为取决于两个条件。

| `do_write` | `valid` | `inode_sync(ctx, inode, do_write)` 的行为 |
| --- | --- | --- |
| `false` | `false` | 从缓存块复制对应的磁盘记录，装入后置为有效。 |
| `false` | `true` | 保留当前内存副本，避免覆盖尚未同步的修改。 |
| `true` | `true` | 更新对应槽位，持有块锁时调用 `cache->sync(ctx, block)`。 |
| `true` | `false` | 按接口约定触发 panic，避免把未装入的记录写回。 |

凡是 `cache->acquire` 得到的块，使用结束后都要 `cache->release`。释放后不能继续通过指向 `block->data` 的指针访问该块。带事务的 `sync` 负责登记修改，持久化由 Lab 5 的提交过程完成。

### 任务 2　共享引用与最后一次释放

实现 `inode_share` 和 `inode_put`。同一个进程也可能多次引用同一个 inode，因此不能用进程数替代引用计数。

- `rc.count` 记录在内存中持有的引用数。`get` 和 `share` 各增加一次引用，每份引用都要有一次匹配的 `put`。
- `entry.num_links` 记录磁盘上的硬链接数。普通文件的最后一个目录项被删除时，这个数可以变为 0，此时已经打开文件的进程仍可能持有引用。

例如，甲打开 `alice` 后，乙删除了它的最后一个名字。甲仍要能读到原来的内容。若此时就回收数据块，别的文件可能会获得这些块。反过来，最后一次关闭仍有名字的文件时，也要保留磁盘内容。

> [!important]
> 调用 `put(ctx, inode)` 前先 `unlock`。最后一份内存引用释放时，只有确认磁盘链接数也为 0，才可清空数据、把磁盘记录标成 `INODE_INVALID` 并同步。若 `get` 后从未调用过 `lock`，判断链接数前也要确保记录有效。内存对象移出共享结构后，确认无人再使用，才可 `kfree`。

**锁与调度。** [Lab 2](./lab2.md) 和 [Lab 3](./lab3.md) 中的等待可能让进程让出 CPU。保护链表和引用变化的自旋锁只应覆盖短临界区，不能持有它等待睡眠锁或缓存 I/O。要考虑最后一次 `put` 和另一个 `get` 同时发生的情况。引用计数的原子加减本身无法保证查找、摘链与释放的安全。

回顾 Lab 5 的 `DEEPSLEEPING`。`acquire_sleeplock` 经 `wait_sem` 可能返回失败，而 `inode_lock` 的返回类型为 `void`。调用者会把返回视为已经持锁。可结合 `unalertable_acquire_sleeplock` 设计等待，保证持锁方能及时释放，不能在等待被打断后继续访问受保护的数据。

### 任务 3　映射、读写与截断

实现 `inode_map`、`inode_read`、`inode_write` 和 `inode_clear`。

1. **映射。** `inode_map(ctx, inode, offset, &modified)` 返回数据块号。已有映射时复用它。缺少映射且 `ctx == NULL` 时返回 0，不得分配。允许分配时使用 `cache->alloc(ctx)`，按需建立直接或间接映射，用 `modified` 告知调用者 inode 元数据是否有变更。修改已存在的索引块时也要单独同步该块。
2. **读取。** 从 `offset` 开始向 `dest` 拷贝，最多读取到文件末尾。按框架约定 `offset <= num_bytes`。从文件末尾读、或请求长度为 0 时，返回 0，不改写目标缓冲区。只读路径不能为缺失的映射分配块。
3. **写入。** 从 `src` 拷贝数据，允许覆盖或从文件末尾追加。遵守 `offset <= num_bytes`、结束位置不溢出且不超过 `INODE_MAX_BYTES` 的约束。覆盖文件中部不能缩短文件。修改数据、块号或长度后分别同步对应的块。读写接口都返回实际传输的字节数。
4. **清空。** 释放所有直接数据块和间接寻址的数据块，最后释放索引块本身。清零块号和文件长度，并同步 inode。`clear` 后文件仍可使用。是否回收 inode 槽位由 `put` 根据引用和链接情况判断。

每轮拷贝前，先比较剩余字节数和当前块剩余空间。例如偏移为 510、请求为 5 字节时，两轮应分别拷贝 2 和 3 字节。再用第 2.3 节的例子检查换块时是否同时切换了寻址方式。

下面是第 2.3 节的上层调用示例。假定 `init_inodes` 已用同一个 `cache` 初始化，`ino` 指向仍有硬链接、长度为 6144 字节的普通文件，`data` 至少有 4 字节。这个例子没有并发删除或截断。它演示调用顺序，无需加入 `inode.c`。

```c
#include <fs/inode.h>

usize lab6_write_example(const BlockCache *cache, usize ino, u8 data[4]) {
    OpContext ctx;
    cache->begin_op(&ctx);
    Inode *p = inodes.get(ino);
    inodes.lock(p);
    usize written = inodes.write(&ctx, p, data, 6142, 4);
    inodes.unlock(p);
    inodes.put(&ctx, p);
    cache->end_op(&ctx);
    return written;
}
```

> [!warning]
> 沿用调用者传入的事务。不要在每个 inode 函数里另开事务或提前调用 `end_op`。实际接入 Lab 5 时，一次操作可登记的不同块数受 `OP_MAX_NUM_BLOCKS` 限制，当前为 10。Mock 的大文件写入没有模拟这项限制。后续接入真实缓存时，上层需为元数据留出额度，并将大写入分批提交。

### 任务 4　目录项查询、插入与删除

实现 `inode_lookup`、`inode_insert` 和 `inode_remove`。调用者持有目录 inode 的锁，三个函数都要检查类型为 `INODE_DIRECTORY`。可以复用上一任务的文件读写逻辑，注意不要重复获取已持有的锁。

`DirEntry` 包含 2 字节的 `inode_no` 和 14 字节的 `name`，每块可放 32 项。编号为 0 表示空槽。按 `defines.h` 的约定，名称长度包含末尾的 `\0`，有效名字最多占 13 字节。比较与复制都要限制在字段范围内，不能只比较前缀。

| 操作 | 接口约定 |
| --- | --- |
| `lookup(dir, name, index)` | 找到时返回 inode 号。若 `index` 非空，写入目录项下标。找不到时返回 0，保留原来的 `*index`。 |
| `insert(ctx, dir, name, ino)` | 重名时返回 `(usize)-1`。可复用空槽，没有空槽时扩展目录。成功时返回新目录项的下标。 |
| `remove(ctx, dir, index)` | 按下标删除。已空的槽位无需修改。可保留空槽，也可收缩目录或移动目录项填补空缺。 |

例如，若 `alice` 位于下标 2，且指向 17 号 inode，那么 `lookup` 返回 17，输出下标 2。删除时传入 2，对应目录文件内的字节偏移是 `2 × 16 = 32`。即使前面已有空槽，插入时也要检查后面是否存在同名项。

本次 `insert`、`remove` 只维护目录内容。目标 inode 的链接数由调用者维护，测试会显式修改并同步它。不要在目录操作里重复增减，也不要在删除一个目录项时直接释放目标文件。

## 4. 思考题

请结合自己的实现和测试现象回答以下五个问题。

1. 一个进程长时间打开文件，另一个进程偶尔读取它。对比 `get/lock/sync/unlock/put` 与把取引用、读入和加锁合并的接口。两种方式各在什么时候产生等待？拆开后调用者多了哪些责任？
2. 用一次打开、共享、删除最后一个名字和依次关闭的过程，列出 `rc.count` 和 `num_links` 的变化。如果只保留其中一个计数器，哪一步会出错？
3. 目录保存为普通的字节序列时，能复用哪些块映射、日志和回收逻辑？如果改用专门的目录块结构，查找和一致性维护各会发生什么变化？
4. 目录频繁增删时，保留空槽、移动末项填洞和收缩尾部各会影响哪些块？结合 Lab 5 的日志开销和目录项下标的变化说明取舍。
5. 一个目录占用 `n` 个槽位。在当前实现中，查找不存在的名字要比较多少次、最多扫描多少个目录数据块？若增加索引，如何保证崩溃恢复后索引与目录内容一致？

## 5. 本地测试

### 5.1 检查编译环境与框架接口

沿用 Lab 5 的 Ubuntu 环境，使用宿主机原生 GNU GCC/G++。Mock 测试无需 QEMU 或启动盘。以下命令都从内核仓库根目录执行。

**先检查框架。** 如果使用的是原始 `lab6` 框架（`d0eb3f1`），可下载[编译兼容补丁](https://jiaxtian.github.io/OS-26Fall-FDU.github.io/assets/lab6-build.patch)，将文件保存到仓库根目录的上一级。仅在尚未修改下列三处时执行这两条命令，第一条检查成功后再执行第二条。

```shell
git apply --check ../lab6-build.patch
git apply ../lab6-build.patch
```

如果已在 Lab 5 中修正过部分文件，或检查未通过，请按下列说明逐项核对，保留自己的实现。无需重复应用补丁。

- 若链接时提示 `undefined reference to '_acquire_spinlock'`，检查 `inode_get`。按 `src/common/spinlock.h` 使用 `acquire_spinlock(&lock)` 和 `release_spinlock(&lock)`，检查每条返回路径。不要重复加锁。
- 若 `src/fs/block_device.c` 报 `memcpy` 未声明，在文件开头包含 `#include <common/string.h>`。
- 在 x86-64 主机上，若 `src/fs/test/mock/printk.cpp` 报 `no such instruction: b printf`，原因是该文件里用了 AArch64 汇编。可将该文件中的汇编转发替换为下面的 C++ 实现。只调整 Mock 的打印接口，保留测试用例和断言。

```cpp
#include <cstdarg>
#include <cstdio>

extern "C" void printk(const char *fmt, ...) {
    va_list args;
    va_start(args, fmt);
    std::vprintf(fmt, args);
    va_end(args);
}
```

**重新配置并构建。** 切换分支后重新运行 CMake，确保生成了新增的 `inode_test` 目标。若旧构建目录用过其他编译器，备份日志后重新生成该目录。

```shell
cmake -S src/fs/test -B src/fs/test/build \
  -DCMAKE_C_COMPILER=gcc -DCMAKE_CXX_COMPILER=g++
cmake --build src/fs/test/build --target inode_test cache_test
```

框架保留了第 3 节的 TODO。仅完成编译修正时，`init` 可能通过，`alloc` 仍会失败。

### 5.2 检查 inode 层

```shell
cmake -E chdir src/fs/test/build stdbuf -oL ./inode_test
```

`src/fs/test/inode_test.cpp` 使用 `mock/cache.hpp` 提供的块缓存，检查内存中的改动和 `end_op` 后的磁盘状态。按下面的顺序定位首个失败用例。

| 用例 | 优先检查 |
| --- | --- |
| `init` | 初始化后模拟磁盘只有根 inode，没有分配数据块。 |
| `alloc` | 分配、提交、释放无链接 inode 后，磁盘上有效记录的数量是否按时变化。 |
| `sync` | 再次加锁后是否保留了已修改的字段，写同步后能否从磁盘副本读到。 |
| `touch` | 批量分配和删除、槽位清零、目录更新与链接数的配合。 |
| `share` | 两次 `get` 和一次 `share` 得到三个引用，逐次 `put` 后才回收。此用例没有先调用 `lock`。 |
| `small_file` | 零长度读、单字节写入、缓存内容被扰动后的读回，以及清空文件。 |
| `large_file` | 65,535 字节的分段与整段写入、跨块读回、间接块释放。 |
| `dir` | 多级目录中的单名查找、未命中时保留下标、清空目录和提交时机。 |

**通过标准。** 上述 8 个不同用例都要出现 `(info) "用例名" passed.`，且没有 `(error)` 或 `(fatal)`。`inode_test` 没有最后的总计行。`runner.hpp` 在部分用例失败时也可能以 0 退出，请核对完整输出。

### 5.3 回归 Lab 5 的块缓存

```shell
cmake -E chdir src/fs/test/build stdbuf -oL ./cache_test
```

这次运行的是你实现的 `cache.c`，下层块设备由 Mock 提供。崩溃测试会写入工作目录下的 `sd.img`。上面的命令把它留在测试构建目录内，`stdbuf -oL` 可避免重定向日志时因 `fork` 重复输出。

按 [Lab 5 的测试说明](./lab5.md) 核对最后一行 `(info) OK: 23 tests passed.`。`overflow`、`alloc` 等用例会主动触发异常，应结合各项结果和最终汇总判断。分别保留两组测试的完整输出。

> [!info]
> 两组测试分别覆盖 inode 层和块缓存层。它们没有将两个真实实现串起来，也没有验证磁盘分区偏移、VirtIO 中断或内核调度。本实验无需在 QEMU 中挂载文件系统。后续接入真实磁盘时，还需把 Lab 4 解析出的分区起点用于块设备层，读取分区内的超级块，并在访问根 inode 前完成日志恢复。

**建议自测。** 试着在 6144 字节的文件中从偏移 6142 写入 4 字节，再从偏移 6140 请求读取 10 字节。预期只读回 6 字节，其中前 2 字节保持原值，后 4 字节为新值。再清空文件，核对数据块和索引块是否都已释放。另可测试重名插入、空槽复用及查找失败时输出参数是否保持原值。

## 6. 评分标准

核心实现考查第 3 节四组任务的正确性，结合第 5 节的测试记录和报告中的实现说明评阅。思考题考查第 4 节五个问题的分析，回答时请指明所依据的代码路径、具体例子或测试现象。各部分分值和迟交规则以本学期 eLearning 作业说明为准。

## 7. 参考资料

1. [课程代码中的 inode 接口](https://github.com/rfieldsy/OS-26Fall-FDU/blob/lab6/src/fs/inode.h)、[磁盘结构](https://github.com/rfieldsy/OS-26Fall-FDU/blob/lab6/src/fs/defines.h)和[块缓存接口](https://github.com/rfieldsy/OS-26Fall-FDU/blob/lab6/src/fs/cache.h)。
2. [本次测试用例](https://github.com/rfieldsy/OS-26Fall-FDU/blob/lab6/src/fs/test/inode_test.cpp)和 [Mock 块缓存](https://github.com/rfieldsy/OS-26Fall-FDU/blob/lab6/src/fs/test/mock/cache.hpp)。
3. [2025 年秋季课程 Lab 6](https://osh2025.fducslg.com/lab/lab6)，可对照阅读文件和目录的设计思路。实验环境、接口和提交方式以本学期为准。

## 8. 实验报告与提交

每位同学在 eLearning 对应作业中提交 **`学号-lab6.pdf` 实验报告**。

报告必须包括以下内容。

1. **实验环境与思路。** 说明 Linux 环境、CPU 架构、编译器和 CMake 版本。用一次具体的文件访问说明目录项、inode 与 Lab 5 块缓存之间的关系。
2. **实现方式。** 列出修改文件和关键函数，说明锁与引用计数如何配合、直接块和间接块如何映射与释放、目录项如何更新，以及哪些修改属于同一事务。如做了框架兼容性修正，请单独注明。
3. **实验结果与调试。** 给出可复现的命令、两组测试的完整输出或日志附件及关键结果截图。分别说明 8 项 inode 测试和 23 项缓存测试的结果及验证范围。记录实际遇到的问题、定位依据和修改效果。
4. **问题回答。** 逐项回答第 4 节的五个问题，结合自己的实现说明取舍。
5. **大模型工具使用情况。** 如使用大模型，注明工具、可见的模型名称或版本和使用环节，简要记录关键提示词、输出摘要、迭代、采纳或舍弃的理由，以及调试验证结果。区分模型建议与本人最终实现。未使用时注明“本次实验未使用大模型工具”。

可用流程图、伪代码或少量关键代码解释实现，无需粘贴大段源码或完整聊天记录。未完成的内容、未通过的测试和已知问题应如实记录。
