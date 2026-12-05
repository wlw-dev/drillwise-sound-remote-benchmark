# Beat This! 小模型原型资源

本文记录冻结原型的规格和历史验证；这些资源不属于当前免费构建。

原始算法与权重：[CPJKU/beat_this](https://github.com/CPJKU/beat_this)，ISMIR 2024，MIT，许可见 LICENSE。使用 `small0`，不是 `final0`；不宣称小模型达到完整模型的精度。

模型转换来源：[nilsbc/beat-this-onnx](https://huggingface.co/nilsbc/beat-this-onnx)，2026-11-27 获取的 `beat_this_small0.onnx`，在本项目内命名为 `small0.onnx`。转换作者公开了输入输出和 PyTorch 数值对照；本项目另验证真实 ONNX/WASM 推理。官方 PyTorch 小模型约 8.1 MB，ONNX 转换文件为 10,555,642 字节。

| 文件 | SHA-256 |
| --- | --- |
| small0.onnx | 53fda6e96afae7f44d898fa5f020272eda967a92839306bf7a3d0898fb8a0d9a |
| mel-filterbank.bin | 57cf87a6ccce2c80898823c13ce260ec5a43b957c0671cfd9233d269f8dc14f2 |

`mel-filterbank.bin` 是使用 torchaudio 2.8.0 `melscale_fbanks(513, 30, 11000, 128, 22050, mel_scale='slaney')` 生成的 float32 小端数组，频率在前、mel 在后，无面积归一化。生成值不含训练权重；许可见 TORCHAUDIO_LICENSE。测试夹具记录相同参数下的官方 log-mel 输出。

输入 `mel`: float32 `[1, frames, 128]`，最大 1500 帧。输出 `beat_logits`、`downbeat_logits`: `[1, frames]`。前端为 22,050Hz 单声道，1024 点周期 Hann，441 hop，中心反射填充，幅度谱除以 sqrt(1024)，`log1p(1000 * mel)`。每块两端各丢弃 6 帧，与官方 `keep_first` 聚合方式一致。

浏览器使用 npm 锁定的 ONNX Runtime Web 1.23.2（MIT，见 ONNXRUNTIME_LICENSE）。Vite 将单线程 WASM 引擎约 11.9 MB 随包输出，不额外复制引擎。模型、滤波器和可执行资源均来自扩展自身，不在运行时下载或上传音频；不要求 WebGPU 或跨域隔离。
