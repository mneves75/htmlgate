class Htmlgate < Formula
  desc "Publish HTML pages and sites to your own htmlgate Instance and get a URL"
  homepage "https://github.com/mneves75/htmlgate"
  # This formula must stay in the tap's Formula/ directory to resolve its source archive.
  url "file://#{Pathname(__FILE__).realpath.dirname}/sources/fbcd40ebcb0371c7eee5865e09326d0455eebcf16de30eae9b536a6b884ef9c0.tar"
  sha256 "fbcd40ebcb0371c7eee5865e09326d0455eebcf16de30eae9b536a6b884ef9c0"
  version "0.9.0"
  revision 1
  license "MIT"

  depends_on "node"

  resource "typescript" do
    url "https://registry.npmjs.org/typescript/-/typescript-7.1.2.tgz"
    sha256 "872601793d27fede54afa4842ee90c697f2c7406e08481a67b78ed0e8474a79a"
  end

  # TypeScript 7's tsc is a launcher for a native compiler shipped as a platform package.
  on_arm do
    resource "typescript-darwin-arm64" do
      url "https://registry.npmjs.org/@typescript/typescript-darwin-arm64/-/typescript-darwin-arm64-7.1.2.tgz"
      sha256 "2b7fe05be9042551561fe37c9e5e9056d2dd44682593e236246a99c45698e673"
    end
  end

  on_intel do
    resource "typescript-darwin-x64" do
      url "https://registry.npmjs.org/@typescript/typescript-darwin-x64/-/typescript-darwin-x64-7.1.2.tgz"
      sha256 "d1765962e9176fda231636bcf6e7b42ac0db538dcf52f01c93786a6cd27a1c60"
    end
  end

  resource "types-node" do
    url "https://registry.npmjs.org/@types/node/-/node-26.6.12.tgz"
    sha256 "6f95258fb2191ed1bd8b5c4e5408e90493e21d33458e14223328612bb2dd7cc2"
  end

  resource "undici-types" do
    url "https://registry.npmjs.org/undici-types/-/undici-types-8.9.0.tgz"
    sha256 "3a587851ccbf1021b20eac8a38eb819d7e2a1ab77aa477cb24cae5473a3e78c6"
  end

  def install
    odie "htmlgate source archive must contain the CLI root" unless (buildpath/"package.json").exist?
    typescript_platform = "typescript-darwin-#{Hardware::CPU.arm? ? "arm64" : "x64"}"
    resource("typescript").stage(buildpath/"node_modules/typescript")
    resource(typescript_platform).stage(buildpath/"node_modules/@typescript/#{typescript_platform}")
    resource("types-node").stage(buildpath/"node_modules/@types/node")
    resource("undici-types").stage(buildpath/"node_modules/undici-types")
    system Formula["node"].opt_bin/"node", "node_modules/typescript/bin/tsc", "-p", "."
    libexec.install "dist", "package.json"
    prefix.install "LICENSE", "README.md"
    (bin/"htmlgate").write <<~EOS
      #!/bin/sh
      exec "#{Formula["node"].opt_bin}/node" "#{libexec}/dist/bin.js" "$@"
    EOS
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/htmlgate --version").strip
  end
end
