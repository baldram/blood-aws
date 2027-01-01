#!/bin/sh
# Part `telemetry` of the proof on AWS itself, read by aws-proof/run.sh: the sampler of
# aws.xray_sampler against AWS X-Ray, and a trace of aws.otel read back from X-Ray.
#
# The run makes a sampling rule of its own, which matches the service blood-aws-example
# and nothing else. proof.xray.main then drives the sampler: it has to fetch the rules of
# the account, decide by the new one, report what it decided and take the quota X-Ray
# answers with. The program of the guide's page on telemetry (telemetry.example.main) then
# asks the sampler the same way, lists the queues of Amazon SQS under a span and sends the
# trace over OTLP to a collector on this machine: the AWS Distro for OpenTelemetry
# Collector, which hands it to X-Ray (PutTraceSegments). The trace is then read back with
# GetTraceSummaries and BatchGetTraces.
# https://docs.aws.amazon.com/xray/latest/devguide/xray-api-sendingdata.html says that
# X-Ray takes a trace id of the W3C's form, which is what aws.otel makes.
#
# The collector runs in Docker, from an image that is named by its digest, and is handed
# credentials that can send segments to X-Ray and do nothing else: those of the role
# blood-aws-proof-collector of aws-proof/role.yaml, assumed here for a quarter of an hour.
# The credentials of the run never enter the container.
# shellcheck shell=sh disable=SC2154  # the variables of aws-proof/lib.sh

RULE=$NAME
SERVICE=blood-aws-example
WORK=$OUT/telemetry
COLLECTOR=$PREFIX-collector
# The AWS Distro for OpenTelemetry Collector v0.52.0, by the digest of its image index (the
# list of its images for amd64 and arm64): a tag can be moved to another image, and a
# digest cannot. The digest is the SHA-256 of what
#   GET https://public.ecr.aws/v2/aws-observability/aws-otel-collector/manifests/v0.52.0
# answered on 2026-12-28 (an OCI image index), computed over the bytes; Docker pulls by the
# digest and ignores the tag before it, which is there for whoever reads this.
# https://github.com/aws-observability/aws-otel-collector/releases
COLLECTOR_DIGEST=sha256:3e59ab30359e7593c4d43e990284a18641b0ffdc6eda557142014e3739c66923
COLLECTOR_IMAGE=public.ecr.aws/aws-observability/aws-otel-collector:v0.52.0@$COLLECTOR_DIGEST
# The same image where AWS also publishes it, on Docker Hub: for v0.52.0 the tag there
# answered with the same digest on 2026-12-29. The first run on AWS could not pull from
# public.ecr.aws, which answered "toomanyrequests: Data limit exceeded": it bounds what an
# address pulls without signing in, and a runner of GitHub shares its address with others.
# https://docs.aws.amazon.com/AmazonECR/latest/public/public-service-quotas.html
# Whichever registry answers, Docker pulls by the digest and refuses anything else, so
# nothing is trusted to Docker Hub: after a new pin (scripts/watch-tools.sh, which asks
# public.ecr.aws alone) it has that digest or the pull from it fails.
COLLECTOR_MIRROR=docker.io/amazon/aws-otel-collector@$COLLECTOR_DIGEST
COLLECTOR_UP=$STATE/telemetry-collector
rm -f "$COLLECTOR_UP"
mkdir -p "$WORK"
build_programs xray

build_example() {
  "$ROOT/scripts/telemetry.sh" pkg fetch
  "$ROOT/scripts/telemetry.sh" build telemetry.example.main -o "$BIN/telemetry-example"
}

# pull_collector: the image from the registry of AWS, three tries, and then from Docker
# Hub, three more. The one that came is in $WORK/collector.image.
pull_collector() {
  for pull_from in "$COLLECTOR_IMAGE" "$COLLECTOR_MIRROR"; do
    pull_try=1
    while [ "$pull_try" -le 3 ]; do
      if docker pull --quiet "$pull_from"; then
        printf '%s\n' "$pull_from" >"$WORK/collector.image"
        return 0
      fi
      echo "the pull of $pull_from failed, try $pull_try of 3"
      pull_try=$((pull_try + 1))
      [ "$pull_try" -gt 3 ] || sleep $((pull_try * 5))
    done
  done
  echo "no registry gave the image of the collector" >&2
  return 1
}

collector_up() {
  mkdir -p "$WORK/collector"
  sed "s/@REGION@/$AWS_REGION/" "$ROOT/aws-proof/collector.yaml" >"$WORK/collector/config.yaml"
  # The collector of the image runs as a user of its own.
  chmod 755 "$OUT" "$WORK" "$WORK/collector"
  chmod 644 "$WORK/collector/config.yaml"
  docker rm --force "$COLLECTOR" >/dev/null 2>&1 || :
  # The image, by its digest: Docker refuses what does not hash to it.
  pull_collector
  collector_image=$(cat "$WORK/collector.image")
  docker image inspect --format 'the collector is {{index .RepoDigests 0}}' "$collector_image"
  # Credentials for the collector alone. They are in a file only this user reads, for as
  # long as it takes Docker to read it, and never on a command line.
  aws sts assume-role --role-arn "arn:aws:iam::$(account):role/$PREFIX-collector" --role-session-name "$COLLECTOR" \
    --duration-seconds 900 --query Credentials --output json >"$WORK/collector.json"
  jq -r --arg region "$AWS_REGION" '"AWS_REGION=\($region)\nAWS_ACCESS_KEY_ID=\(.AccessKeyId)\nAWS_SECRET_ACCESS_KEY=\(.SecretAccessKey)\nAWS_SESSION_TOKEN=\(.SessionToken)"' \
    "$WORK/collector.json" >"$WORK/collector.env"
  rm -f "$WORK/collector.json"
  collector_started=0
  docker run --detach --name "$COLLECTOR" --publish 127.0.0.1:4318:4318 --env-file "$WORK/collector.env" \
    --volume "$WORK/collector:/etc/proof:ro" "$collector_image" --config /etc/proof/config.yaml || collector_started=$?
  rm -f "$WORK/collector.env"
  [ "$collector_started" -eq 0 ]
  # Its OTLP receiver answers a GET with 405: it listens.
  retry 30 2 collector_listens || {
    docker logs "$COLLECTOR" >&2 || :
    return 1
  }
  # For the checks that follow: there is a collector to send to.
  : >"$COLLECTOR_UP"
}

collector_listens() {
  code=$(curl --silent --noproxy '*' --max-time 2 --output /dev/null --write-out '%{http_code}' http://127.0.0.1:4318/v1/traces) || return 1
  [ "$code" != 000 ]
}

traced() {
  OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 "$BIN/telemetry-example" >"$WORK/example.out" 2>&1 || {
    cat "$WORK/example.out"
    return 1
  }
  head -n 12 "$WORK/example.out"
  grep -q "the trace is recorded, by the rule $RULE" "$WORK/example.out"
  grep -Eq 'the collector took [1-9][0-9]* spans' "$WORK/example.out"
  # The collector sends what it has every two seconds. What its log says of X-Ray is shown
  # here and decides nothing: the next check reads the trace back.
  sleep 15
  docker logs "$COLLECTOR" >"$OUT/logs/telemetry-collector.log" 2>&1 || :
  grep -Ei 'error|refused|dropp' "$OUT/logs/telemetry-collector.log" | head -n 20 || :
}

# The trace, read back. When X-Ray does not show it, what the collector logged since it took
# the spans is printed: its X-Ray exporter logs what X-Ray refused, and retries later than
# the fifteen seconds `traced` waits. It is shown and decides nothing.
read_back() {
  "$BIN/proof-xray" traces "$SERVICE" && return 0
  echo "the log of the collector, its last 60 lines:"
  docker logs "$COLLECTOR" 2>&1 | tail -n 60 | cut -c1-600 || :
  return 1
}

collector_down() {
  docker logs "$COLLECTOR" >"$OUT/logs/telemetry-collector.log" 2>&1 || :
  docker rm --force "$COLLECTOR"
}

check "build the program of the guide's page on telemetry" build_example
check "a sampling rule of the run" "$BIN/proof-xray" create-rule "$RULE" "$SERVICE"
check "the sampler: the rules of the account, a report, a quota" "$BIN/proof-xray" sample "$RULE" "$SERVICE"
if command -v docker >/dev/null 2>&1; then
  check "the AWS Distro for OpenTelemetry Collector, on this machine" collector_up
  if [ -e "$COLLECTOR_UP" ]; then
    check "a trace, sampled by the rule and sent to the collector" traced
    check "the trace, read back from X-Ray with BatchGetTraces" read_back
  else
    # The check above failed, and the part with it. Nothing was sent, so there is nothing
    # to wait five minutes for in X-Ray.
    skip "a trace, sampled by the rule and sent to the collector" "not run: the collector is not there"
    skip "the trace, read back from X-Ray with BatchGetTraces" "not run: the collector is not there"
  fi
  check "stop the collector" collector_down
else
  skip "a trace sent through a collector and read back from X-Ray" "no docker on this machine"
fi
check "delete the sampling rule" "$BIN/proof-xray" delete-rule "$RULE"
