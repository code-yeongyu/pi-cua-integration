# Guard every workflow, including PR targets and matrix overrides. An unknown
# expression or reusable call needs review before it can choose a runner.
require "yaml"

hosted = %w[ubuntu-latest ubuntu-slim macos-latest windows-latest]
Dir.glob(".github/workflows/*.{yml,yaml}").each do |file|
  workflow = YAML.safe_load_file(file, aliases: true)
  jobs = workflow.fetch("jobs")
  if File.basename(file) == "publish.yml"
    tests = jobs.fetch("test").fetch("steps")
    pack = jobs.fetch("pack")
    upload = jobs.fetch("publish")
    abort file unless pack["runs-on"] == "ubuntu-latest" && !pack.key?("needs")
    abort file unless pack["permissions"] == {"contents" => "read"}
    checkout = pack.fetch("steps").first
    abort file unless checkout.fetch("uses").start_with?("actions/checkout@") && checkout.dig("with", "ref") == "${{ github.sha }}"
    (tests + pack["steps"]).each do |step|
      case step["uses"]
      when %r{^actions/(cache|download-artifact)} then abort file
      when %r{^oven-sh/setup-bun@} then abort file unless step.dig("with", "no-cache") == true
      when %r{^actions/setup-node@}
        abort file unless step.dig("with", "package-manager-cache") == false && !step.dig("with", "cache")
      end
    end
    tests.each do |step|
      abort file if step["uses"].to_s.start_with?("actions/upload-artifact")
      abort file if step["run"].to_s.match?(/\bnpm pack\b(?! --dry-run)|\bsha256sum\b/)
    end
    abort file unless upload["runs-on"] == "ubuntu-latest" && upload.fetch("needs").sort == %w[pack test]
    abort file unless upload.dig("steps", 0, "with", "name") == "${{ needs.pack.outputs.artifact }}"
    abort file unless upload["steps"].any? { |step| step.dig("env", "MANIFEST") == "${{ needs.pack.outputs.manifest }}" }
  end
  jobs.each do |id, job|
    runner = job.fetch("runs-on")
    next if hosted.include?(runner)
    if File.basename(file) == "publish.yml" && id == "test"
      # YAML 1.1 parses the unquoted key "on" as true.
      events = workflow["on"] || workflow[true]
      abort file unless events.keys.sort == %w[release workflow_dispatch]
      abort file unless job["if"] == "github.repository == 'code-yeongyu/pi-cua-integration' && (!inputs.expected_sha || inputs.expected_sha == github.sha)"
      abort file unless job["permissions"] == {"contents" => "read", "actions" => "read"}
      abort file unless runner == "${{ (inputs.hosted_fallback || github.run_attempt > 1) && 'ubuntu-latest' || 'instabox-medium' }}"
      next
    end
    if runner == "${{ matrix.os }}"
      matrix = job.fetch("strategy").fetch("matrix")
      labels = matrix.fetch("os", []) + matrix.fetch("include", []).map { |row| row.fetch("os") }
      next if !labels.empty? && (labels - hosted).empty?
    end
    abort "Unexpected runner in #{file} / #{id}"
  end
end
