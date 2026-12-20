GO      ?= go
export GOTOOLCHAIN ?= go1.27.2

.PHONY: bundle start build web test test-packages run dev clean android android-test ios-test

build: web            ## build frontend + single binary bin/lifeagent
	$(GO) build -o bin/lifeagent ./cmd/lifeagent

web:
	cd web && pnpm install --frozen-lockfile && pnpm build
	touch web/dist/.gitkeep   # vite empties dist/; keep the embed dir in git

test:
	$(GO) vet ./... && $(GO) test ./...

test-packages:
	@set -eu; root=$$(mktemp -d); trap 'rm -rf "$$root"' EXIT; \
	for dir in pkg/*/; do \
		name=$$(basename "$$dir"); \
		cp -R "$$dir" "$$root/$$name"; \
		(cd "$$root/$$name" && export GOWORK=off GOPROXY=off && \
			$(GO) mod init "example.com/$$name" && $(GO) test -race ./...); \
	done

# Ignore generic AGENT and PROJECT inherited from an unrelated shell.
start: export LIFEAGENT_FIRST_TOOL := $(if $(findstring command line,$(origin AGENT)),$(AGENT))
start: export LIFEAGENT_FIRST_PROJECT := $(if $(findstring command line,$(origin PROJECT)),$(PROJECT))
start: build        ## first run, optionally AGENT=codex PROJECT=/absolute/git/root
	./bin/lifeagent init -agent "$$LIFEAGENT_FIRST_TOOL" -project "$$LIFEAGENT_FIRST_PROJECT"
	./bin/lifeagent -config config.yaml

bundle: build       ## zip for this OS and architecture
	sh scripts/local-bundle.sh

run: build            ## run with ./config.yaml
	./bin/lifeagent -config config.yaml

dev:                  ## backend only; run `cd web && pnpm dev` in another shell
	$(GO) run ./cmd/lifeagent -config config.yaml -debug

android:              ## Android App → android/app/build/outputs/apk/release/app-release.apk (needs JDK 17 + Android SDK, see docs/android.md)
	cd android && ./gradlew --console=plain assembleRelease

ios-test:
	sh scripts/ios-test.sh

android-test:
	cd android && ./gradlew --console=plain testDebugUnitTest lintRelease

clean:
	rm -rf bin web/dist/assets web/dist/index.html
