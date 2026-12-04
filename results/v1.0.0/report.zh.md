# Drillwise 声音遥控算法对照 · v1.0.0

练琴时，用短敲击或扫弦切换视频乐句。2026-12-04 实测。自研匹配器在本机独立重发中命中 3/3、误触 0/6。Kymatio 在同一录音的加噪复现中命中最多。

[中文教程](https://drillwise.club/zh/blog/sound-remote-switch-phrases) · [JSON](benchmark.json) · [Spoken CSV](spoken.csv) · [Repeats CSV](repeats.csv) · [Noise CSV](noise.csv)

## 独立重发与误触

三种私人短口令，各取独立的一遍作为正例，另外两种作为负例。使用离线默认门槛。完整三指令配置三轮留一为 9/9，错触和漏识均为 0。

| 算法 | 正确触发 | 其他声音误触 |
| --- | ---: | ---: |
| Drillwise | 3/3 | 0/6 |
| Essentia.js MFCC + DTW | 3/3 | 2/6 |
| Kymatio + DTW | 3/3 | 2/6 |
| find-audio | 1/3 | 0/6 |
| aubio | 9 条起音诊断 | — |
| dDTW (fixed) | 3/3 | 2/6 |
| dDTW (learned) | 3/3 | 2/6 |
| Olaf | 0/3 | 0/6 |
| Panako | 0/3 | 0/6 |

## 同一录音的加噪复现

原声、白噪声／粉红噪声／合成练琴背景（各 20、10、0 dB）与 75 ms 回声，共 11 条条件。先混音再切分。三种 0 dB 条件对所有算法均切分失败。以下分母同时显示切分成功及全部条件。

| 算法 | 命中 / 成功切分 | 命中 / 所有条件 |
| --- | ---: | ---: |
| Drillwise | 4/8 | 4/11 |
| Essentia.js MFCC + DTW | 4/8 | 4/11 |
| Kymatio + DTW | 8/8 | 8/11 |
| find-audio | 3/8 | 3/11 |
| dDTW (fixed) | 4/8 | 4/11 |
| dDTW (learned) | 4/8 | 4/11 |
| Olaf | 0/8 | 0/11 |
| Panako | 0/8 | 0/11 |

## 真人短词与公共语料

FSDD 六位说话人各登记三组数字，每词两遍模板。用其余五位说话人的未登记词确定本轮门槛。

| 算法 | 正确排第一 | 正确触发 | 触发错动作 | 未登记词误触 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Drillwise | 234/270 | 21/270 | 0/270 | 2/630 |
| Essentia.js MFCC + DTW | 268/270 | 32/270 | 0/270 | 4/630 |
| Kymatio + DTW | 260/270 | 42/270 | 0/270 | 2/630 |

三种方法在钢琴和弦、物体音色及敲击次数三组实验中各正确排名 9/9。GuitarSet 派生的 6,441 组重复指令组合全部被插件拒绝。使用私人模板测试 248 个吉他背景片段，原声及模拟外放均为 0 误触。Olaf 和 Panako 均命中公开吉他长片段，独立短口令重发均为 0/3。aubio 在三击对照里检出了三个起音。

公开语料可按[复现方法](../../REPRODUCE.md)复跑。独立重发、模板加噪、九段留一和用私人模板进行的吉他背景／暂停继续测试仅发布衍生结果。噪声实验只有一份原始录音，独立重发仅三条正例。

## 推荐引用

Drillwise (2026). *Drillwise Sound Remote Benchmark, v1.0.0*. [GitHub release](https://github.com/wlw-dev/drillwise-sound-remote-benchmark/releases/tag/v1.0.0).
