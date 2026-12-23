# Names and sizes of the voices, and of what goes with them.
ID=$(gh api repos/k2-fsa/sherpa-onnx/releases/tags/tts-models --jq .id)
for page in 1 2 3 4 5 6 7 8; do gh api "repos/k2-fsa/sherpa-onnx/releases/$ID/assets?per_page=100&page=$page" --jq '.[] | "\(.name) \(.size) \(.digest)"'; done | grep -v "piper\|mimic3\|coqui\|melo\|cantonese\|-mms\|icefall\|vits" | head -80
