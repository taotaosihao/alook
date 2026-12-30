"""Turns silero_vad_16k_op15.onnx (https://github.com/snakers4/silero-vad, v6.2, MIT) into the plain numbers that VoiceDetector.kt reads.

python3 scripts/private/voice_model.py silero_vad_16k_op15.onnx scripts/private/android/assets/silero-vad-16k.bin
"""

import sys

import onnx
from onnx import numpy_helper

NAMES = [
    "stft.forward_basis_buffer",
    *(f"encoder.{layer}.reparam_conv.{part}" for layer in range(4) for part in ("weight", "bias")),
    "decoder.rnn.weight_ih",
    "decoder.rnn.weight_hh",
    "decoder.rnn.bias_ih",
    "decoder.rnn.bias_hh",
    "decoder.decoder.2.weight",
    "decoder.decoder.2.bias",
]

source, target = sys.argv[1:]
tensors = {tensor.name: numpy_helper.to_array(tensor) for tensor in onnx.load(source).graph.initializer}
if set(tensors) != {f"model.{name}" for name in NAMES}:
    raise ValueError("The model has other parts than expected")
with open(target, "wb") as file:
    for name in NAMES:
        file.write(tensors[f"model.{name}"].astype("<f4").tobytes())
