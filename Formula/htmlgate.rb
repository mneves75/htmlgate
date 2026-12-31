class Htmlgate < Formula
  desc "Publish HTML pages and sites to your own htmlgate Instance and get a URL"
  homepage "https://github.com/mneves75/htmlgate"
  # The tap is this repository, so the tagged source is already on this machine.
  url "file://#{Pathname(__FILE__).realpath.dirname.parent}", using: :git, tag: "v0.10.1"
  license "MIT"

  depends_on "node"

  def install
    libexec.install "packages/cli/src", "packages/cli/package.json"
    prefix.install "packages/cli/LICENSE", "packages/cli/README.md"
    # Node reads the TypeScript as it is. It keeps what it made of it, so the next start takes two thirds of the time.
    (bin/"htmlgate").write <<~SH
      #!/bin/sh
      cache="${XDG_CACHE_HOME:-${HOME:+$HOME/.cache}}"
      [ -z "$cache" ] || export NODE_COMPILE_CACHE="${NODE_COMPILE_CACHE-$cache/htmlgate}"
      exec "#{Formula["node"].opt_bin}/node" "#{libexec}/src/bin.ts" "$@"
    SH
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/htmlgate --version").strip
  end
end
