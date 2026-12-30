# Exercise the release steps with a virtual clock and local command doubles.
# No other test covers npm visibility or the ordering of release writes.
require "yaml"
require "tmpdir"
require "open3"
require "json"
require "digest"
require "base64"

job = YAML.safe_load_file(".github/workflows/publish.yml", aliases: true).fetch("jobs").fetch("publish")
steps = job.fetch("steps")
submit = steps.find { |step| step["id"] == "upload" }
upload = submit.fetch("run")
verify = steps.find { |step| step["name"] == "Verify npm integrity" }.fetch("run")
finish = ""
success = %w[publish]
abort "Allow time for upload and verification" unless job.fetch("timeout-minutes") > 15

doubles = <<~'BASH'
  unset SECONDS
  SECONDS=0
  sleep() { echo "$1" >> delays; SECONDS=$((SECONDS + $1)); }
  git() { test "$1" = ls-remote; }
  npm() { test "$1" = publish; echo publish >> writes; }
  gh() {
    case "$*" in
      *'/jobs?filter=all'*) jq -r "${!#}" history.json ;;
      *) exit 89 ;;
    esac
  }
  curl() {
    [[ "$*" == *"Cache-Control: no-cache"* ]] || exit 90
    echo "${!#}" >> urls
    code=$(head -1 replies)
    sed -i '1d' replies
    hash="$SRI"
    if [[ "$code" == wrong ]]; then code=200; hash=other; fi
    printf '{"dist":{"integrity":"%s"}}' "$hash" > registry.json
    echo "${code:-404}"
  }
BASH

Dir.mktmpdir do |dir|
  Dir.chdir(dir) do
    File.write("package.tgz", "fixture")
    env = {
      "VERSION" => "1.2.3", "SRI" => "sha512-" + Base64.strict_encode64(Digest::SHA512.digest("fixture")),
      "GITHUB_SHA" => "commit", "EXPECTED_SHA" => "commit", "GITHUB_REPOSITORY" => "example/project",
      "GITHUB_RUN_ID" => "123", "GITHUB_OUTPUT" => "output", "GITHUB_STEP_SUMMARY" => "summary",
      "NODE_AUTH_TOKEN" => "fixture"
    }
    run = lambda do |attempt, replies, expected, delays, writes|
      File.write("replies", replies.join("\n") + "\n")
      %w[delays urls output].each { |file| File.write(file, "") }
      result = File.read("writes").include?("publish") ? "success" : "failure"
      history = {jobs: [{name: "publish", steps: [{name: submit.fetch("name"), conclusion: result}]}]}
      File.write("history.json", JSON.generate(history))
      script = doubles + upload + "\nSTATUS=$(cut -d= -f2 output)\n" + verify + "\n" + finish
      log, status = Open3.capture2e(env.merge("GITHUB_RUN_ATTEMPT" => attempt.to_s),
        "bash", "-eo", "pipefail", "-c", script, unsetenv_others: true)
      abort log unless expected ? (!status.success? && log.include?(expected)) : status.success?
      abort "Unexpected retry schedule" unless File.read("delays").split.map(&:to_i) == delays
      urls = File.readlines("urls")
      abort "Each registry request must be fresh" unless urls == urls.uniq
      abort "Unexpected writes" unless File.read("writes").split == writes
    end

    File.write("writes", "")
    run.call(1, %w[404 404 404 503 200], nil, [10, 20, 30], success)
    File.write("writes", "")
    run.call(1, %w[404 wrong], "integrity differs", [], %w[publish])
    File.write("writes", "")
    run.call(1, %w[404], "Rerun only the publish job", [10, 20] + [30] * 29, %w[publish])
    run.call(2, %w[404 404 200], nil, [10], success)
    File.write("writes", "")
    run.call(2, %w[200], nil, [], success.drop(1))
    File.write("writes", "")
    run.call(2, %w[404 200], nil, [], success)
  end
end
puts "6 npm release simulations passed"
