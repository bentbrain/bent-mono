#!/usr/bin/env bash
# Starts the image with throwaway settings and checks its health, defaults and operator commands.
set -euo pipefail

image=$1
work=$(mktemp -d)
name="climate-signer-test-$$"
cleanup() {
  docker rm --force "$name" > /dev/null 2>&1 || true
  docker volume rm "$name" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

openssl ecparam -name prime256v1 -genkey -noout > "$work/key"
web_key=$(docker run --rm "$image" new-web-key | tail -n 1)
config=$(printf '{"publicOrigin":"https://signer.example","webPublicKey":"%s","grantCheckUrl":"https://drive.example/api/commands/grant","teslaRegion":"na","owners":[{"userId":"user-1","name":"Alex","vehicles":[{"vin":"TESTV1N0000000001","name":"Family car"}]}]}' "$web_key")

docker run --detach --name "$name" --read-only --cap-drop ALL \
  --security-opt no-new-privileges --publish 127.0.0.1::8080 --volume "$name:/data" \
  --env SIGNER_CONFIG="$config" --env TESLA_COMMAND_KEY="$(cat "$work/key")" "$image" > /dev/null
address=$(docker port "$name" 8080 | head -n 1)

for _ in $(seq 20); do
  if curl --fail --silent "http://$address/health"; then break; fi
  sleep 0.5
done
curl --fail --silent "http://$address/health" > /dev/null
docker exec "$name" /climate-signer commands status | grep -x "Commands are off."
# Host consoles may start as root. The signer must still be able to use its database afterwards.
docker run --rm --user 0 --volume "$name:/data" "$image" commands off
docker exec "$name" /climate-signer commands on
docker exec "$name" /climate-signer log verify
# Serving as root is refused.
if docker run --rm --user 0 "$image" serve 2> "$work/root"; then exit 1; fi
grep --quiet "must not run as root" "$work/root"
if docker logs "$name" 2>&1 | grep --quiet "PRIVATE KEY"; then
  echo "The log contains the key." >&2
  exit 1
fi
