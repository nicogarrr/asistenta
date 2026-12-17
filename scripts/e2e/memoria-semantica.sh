#!/bin/sh
# Sonda manual en Linux. Si no se puede aislar la red, no arranca el daemon.
set -eu

if [ "$#" -ne 1 ]; then
  echo 'Uso: sh scripts/e2e/memoria-semantica.sh /ruta/al/cache-de-modelos' >&2
  exit 2
fi
if [ "$(uname -s)" != Linux ] || ! command -v bwrap >/dev/null || ! command -v ip >/dev/null; then
  echo 'La prueba necesita Linux, bubblewrap e iproute2; no hay modo con red.' >&2
  exit 2
fi
raiz=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
case "$raiz" in
  /tmp/*) echo 'Para esta sonda usa un checkout fuera de /tmp, que se monta aislado.' >&2; exit 2 ;;
esac
cache=$(CDPATH='' cd -- "$1" && pwd -P)
node=$(readlink -f "$(command -v node)")
version=$(env -i "$node" -p 'process.versions.node.split(".")[0]')
if [ "$version" -lt 24 ]; then
  echo 'La prueba necesita Node.js 24 o posterior.' >&2
  exit 2
fi
espacio=$(readlink /proc/self/ns/net)

# Monta todo en solo lectura; solo el tmpfs de la sonda admite escrituras. No
# se heredan proxies, configuración del usuario ni credenciales del entorno.
exec bwrap --unshare-user --unshare-net --unshare-pid --unshare-ipc \
  --die-with-parent --cap-drop ALL --ro-bind / / --proc /proc --dev /dev \
  --tmpfs /run --tmpfs /tmp --dir /tmp/qa --dir /tmp/qa/home \
  --ro-bind "$raiz" "$raiz" --ro-bind "$cache" /tmp/qa/modelos \
  --clearenv --setenv PATH "$(dirname -- "$node"):/usr/bin:/bin:/usr/sbin:/sbin" \
  --setenv HOME /tmp/qa/home --setenv TMPDIR /tmp/qa --setenv LANG C.UTF-8 \
  --setenv PA_E2E_ENTRY src --setenv PA_QA_PARENT_NETNS "$espacio" --chdir "$raiz" \
  -- /bin/sh -eu -c '
    [ "$(readlink /proc/self/ns/net)" != "$PA_QA_PARENT_NETNS" ]
    [ "$(ip -o link show up | cut -d " " -f 2)" = "lo:" ]
    ! ip -4 route get 203.0.113.1 >/dev/null 2>&1
    ! ip -6 route get 2001:db8::1 >/dev/null 2>&1
    exec node scripts/e2e/memoria-semantica.mjs /tmp/qa/modelos
  '
