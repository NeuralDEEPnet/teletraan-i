for q in supertonic; do for a in csukuangfj csukuangfj2 k2-fsa; do curl -fsS "https://huggingface.co/api/models?search=$q&author=$a&limit=40" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log("::",JSON.parse(s).map((m)=>m.id).join(" ")))'; done; done
for repo in $(for a in csukuangfj csukuangfj2 k2-fsa; do curl -fsS "https://huggingface.co/api/models?search=supertonic&author=$a&limit=40"; done | grep -o '"id":"[^"]*"' | cut -d'"' -f4 | sort -u); do
  curl -fsS "https://huggingface.co/api/models/$repo?blobs=true" -o m.json || continue
  node -e 'const m = JSON.parse(require("fs").readFileSync("m.json")); console.log("::", m.id, m.sha); for (const f of m.siblings) console.log("::  ", f.rfilename, f.size, f.lfs?.sha256 ?? "");'
done
curl -fsSL https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2 | tar -xj; cd sherpa-onnx-supertonic*; sha256sum *; cat README.md | head -40; cat LICENSE | cut -c1-400
curl -fsSL https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0/tokens.txt | sha256sum
curl -fsSL https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx | sha256sum
