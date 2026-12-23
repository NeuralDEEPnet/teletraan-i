# Which speech models there are, how big each file is, and its checksum.
for repo in csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 csukuangfj/kokoro-int8-multi-lang-v1_1 csukuangfj/kokoro-multi-lang-v1_0 csukuangfj/kokoro-int8-multi-lang-v1_0 csukuangfj/kokoro-en-v0_19 csukuangfj/kokoro-int8-en-v0_19 csukuangfj/vad csukuangfj/sherpa-onnx-vad; do
  curl -fsS "https://huggingface.co/api/models/$repo?blobs=true" -o m.json || { echo "== $repo: none"; continue; }
  node -e '
    const m = JSON.parse(require("fs").readFileSync("m.json")); console.log("==", m.id, m.sha, m.lastModified, JSON.stringify(m.cardData?.license ?? m.tags?.filter((t) => /license/.test(t))));
    const files = m.siblings.filter((f) => !/espeak-ng-data|dict\//.test(f.rfilename)); const rest = m.siblings.filter((f) => !files.includes(f));
    for (const f of files) console.log("  ", f.rfilename, f.size, f.lfs?.sha256 ?? ""); console.log("   others:", rest.length, "files,", rest.reduce((s, f) => s + (f.size ?? 0), 0));'
done
curl -fsS "https://huggingface.co/api/models?author=csukuangfj&search=kokoro&limit=40" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).map((m)=>m.id).join("\n")))'
curl -fsS "https://huggingface.co/api/models?search=silero&author=csukuangfj&limit=40" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).map((m)=>m.id).join("\n")))'
for tag in asr-models tts-models; do gh api "repos/k2-fsa/sherpa-onnx/releases/tags/$tag" --jq '.id' | while read id; do for page in 1 2 3 4 5 6 7; do gh api "repos/k2-fsa/sherpa-onnx/releases/$id/assets?per_page=100&page=$page" --jq '.[] | select(.name | test("kokoro|silero|parakeet-tdt-0.6b-v3|moonshine.*en|parakeet-unified|kws.*en|pocket|supertonic|nemotron")) | "\(.name) \(.size) \(.digest)"'; done; done; done
