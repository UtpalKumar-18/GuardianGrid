{
  description = "GuardianGrid development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/f13cc2263db2091fb4650f8029eb334455cbde33";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs {
          inherit system;
          config.allowUnfree = true;
        };
      in {
        devShells.default = pkgs.mkShell {
          packages = with pkgs; [
            nodejs_22
            mongodb-ce
            mongosh
            git
            openssl
            curl
          ];

          shellHook = ''
            export MONGOMS_SYSTEM_BINARY="${pkgs.mongodb-ce}/bin/mongod"
            export MONGOMS_VERSION="${pkgs.mongodb-ce.version}"
            echo "GuardianGrid devShell ready (Node $(node -v), npm $(npm -v), mongod $(mongod --version | head -n1))"
          '';
        };
      });
}
