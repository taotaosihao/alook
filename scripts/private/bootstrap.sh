set -eu
umask 077
cd "$HOME/.alook-private"
export PATH="$HOME/.nvm/versions/node/v24.22.2/bin:$HOME/.nvm/versions/node/v24.15.0/bin:$HOME/.local/bin:$PATH"
export ALOOK_DATA_DIR="$PWD/data"
set -- data/daemons/*.credential.json
test "$#" = 1 && test -f "$1"
id=$(basename "$1" .credential.json)
test -d runtime && test ! -L runtime && test ! -e runtime-109
mkdir -p releases/0.1.110
tar xzf bootstrap.tgz -C releases/0.1.110
node releases/0.1.110/dist/cli/index.js daemon start --help >/dev/null
if [ "$(uname)" = Linux ]; then
  mkdir -p ~/.config/systemd/user/alook-private.service.d
  printf '[Service]\nExitType=cgroup\nRestart=always\n' >~/.config/systemd/user/alook-private.service.d/updates.conf
  systemctl --user daemon-reload
  systemctl --user stop alook-private
else
  ./alook daemon stop "$id" >bootstrap.log 2>&1
fi
mv runtime runtime-109
ln -s releases/0.1.110 runtime
if [ "$(uname)" = Linux ]; then
  systemctl --user start alook-private
else
  ./alook daemon start --id "$id" >>bootstrap.log 2>&1
fi
