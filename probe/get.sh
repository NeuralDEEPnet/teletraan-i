# Gets the speech package and the models that a trial needs: get.sh parakeet kokoro nemotron moonshine
mkdir -p speech/kokoro/espeak-ng-data && cd speech
H=https://huggingface.co/csukuangfj; G=https://github.com/k2-fsa/sherpa-onnx/releases/download
npm init -y > /dev/null; npm install sherpa-onnx-node@2.0.4 2>&1 | tail -1
for what in "$@"; do case $what in
  parakeet) R=$H/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0; curl -fsSL --parallel --remote-name-all $R/encoder.int8.onnx $R/decoder.int8.onnx $R/joiner.int8.onnx $R/tokens.txt $R/test_wavs/en.wav -w '%{filename_effective} %{time_total} s\n';;
  kokoro) curl -fsSL $G/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2 | tar -xj --strip-components 1 -C kokoro;;
  kokorofull) mkdir -p kokorofull && curl -fsSL $G/tts-models/kokoro-multi-lang-v1_0.tar.bz2 | tar -xj --strip-components 1 -C kokorofull;;
  supertonic) mkdir -p supertonic && curl -fsSL $G/tts-models/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2 | tar -xj --strip-components 1 -C supertonic;;
  supertonic3) mkdir -p supertonic3 && curl -fsSL $G/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2 | tar -xj --strip-components 1 -C supertonic3;;
  kittens) for k in mini micro nano; do mkdir -p kitten$k; done; curl -fsSL $G/tts-models/kitten-mini-en-v0_8.tar.bz2 | tar -xj --strip-components 1 -C kittenmini; curl -fsSL $G/tts-models/kitten-micro-en-v0_8.tar.bz2 | tar -xj --strip-components 1 -C kittenmicro; curl -fsSL $G/tts-models/kitten-nano-en-v0_8-int8.tar.bz2 | tar -xj --strip-components 1 -C kittennano; curl -fsSLO $H/kokoro-multi-lang-v1_0/resolve/main/lexicon-us-en.txt;;
  nemotron) mkdir -p nemotron && curl -fsSL $G/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2 | tar -xj --strip-components 1 -C nemotron;;
  moonshine) mkdir -p moonshine && curl -fsSL $G/asr-models/sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2 | tar -xj --strip-components 1 -C moonshine;;
  vad) curl -fsSLO $G/asr-models/silero_vad.onnx;;
esac; done
ls -la . kokoro nemotron moonshine 2>/dev/null | grep -v "^d\|^total"
