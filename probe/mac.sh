# What Codex's sandbox on a Mac opens by itself.
export PATH="$PWD/node_modules/.bin:$PATH"
codex --version
export CODEX_HOME="$HOME/dex"; mkdir -p "$CODEX_HOME" "$HOME/work"
for place in /tmp/person /var/tmp/person "$HOME/person" /Users/Shared/person; do mkdir -p $place; echo KEY=secret > $place/.env; done
script='for p in /tmp/person /private/tmp/person /var/tmp/person /private/var/tmp/person $HOME/person /Users/Shared/person; do echo "$p: $(cat $p/.env 2>&1) | $(echo x 2>&1 > $p/new && echo wrote)"; done'
say() { ( cd "$HOME/work" && codex sandbox -c "permissions.t.filesystem=$1" -c permissions.t.network.enabled=false --permission-profile t -- /bin/bash -c "$script" 2>&1 | cut -c1-300 ); rm -f /tmp/person/new /var/tmp/person/new "$HOME/person/new" /Users/Shared/person/new; }
echo "== minimal"; say '{":minimal"="read",":workspace_roots"={"."="write"}}'
echo "== with tmp"; say '{":minimal"="read",":workspace_roots"={"."="write"},":slash_tmp"="write",":tmpdir"="write"}'
echo "== with none"; say '{":minimal"="read",":workspace_roots"={"."="write"},"/private/tmp/person"="none","/private/var/tmp/person"="none"}'
echo "== with deny"; say '{":minimal"="read",":workspace_roots"={"."="write"},"/private/tmp/person"="deny","/private/var/tmp/person"="deny"}'
sed -i '' "s|run: \`cat '|run: \`sleep 4; cat '|" test/folder.test.ts
grep -c "sleep 4; cat" test/folder.test.ts
( while sleep 0.4; do ps -axww -o args | grep "^/usr/bin/sandbox-exec" >> /tmp/policies.txt; done ) &
node --test --test-timeout=180000 --test-name-pattern "codex can't reach" test/folder.test.ts | grep -E "ok|KEY|actual|agent"
sort -u /tmp/policies.txt | cut -c1-30000 | sed 's/) (/)\n(/g' | grep -nE "tmp|READABLE|WRITABLE|sandbox-exec|-D" | cut -c1-6000 | head -80
