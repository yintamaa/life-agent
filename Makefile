export GOTOOLCHAIN ?= go1.27.2
# Toolchains installed via golang.org/dl also work without a global go shim.
ifeq ($(shell command -v go),)
ifneq ($(wildcard $(HOME)/sdk/$(GOTOOLCHAIN)/bin/go),)
GO ?= $(HOME)/sdk/$(GOTOOLCHAIN)/bin/go
export PATH := $(HOME)/sdk/$(GOTOOLCHAIN)/bin:$(PATH)
endif
endif
GO ?= go

.PHONY: bundle windows start build hub-status upgrade rollback node-status reload upgrade-node rollback-node upgrade-all web test test-node-update test-packages run dev clean android android-test ios-test ios-source

build: web            ## build frontend + single binary bin/lifeagent
	$(GO) build -o bin/lifeagent ./cmd/lifeagent

HUB_CONFIG ?= config.yaml

hub-status:           ## show supervisor, Hub and local Node versions
	./bin/lifeagent hub status -config "$(HUB_CONFIG)"

upgrade: hub-status   ## update the running Hub, keep all Node processes
	$(MAKE) build
	./bin/lifeagent hub upgrade -config "$(HUB_CONFIG)"

rollback:             ## switch this running Hub back to the previous image
	./bin/lifeagent hub rollback -config "$(HUB_CONFIG)"

node-status:          ## actual executor version, config and draining workers
	./bin/lifeagent hub status-node -config "$(HUB_CONFIG)"

reload:               ## apply the saved node config immediately
	./bin/lifeagent hub reload -config "$(HUB_CONFIG)"

upgrade-node: node-status  ## build once and switch new turns to this executor
	$(MAKE) build
	./bin/lifeagent hub upgrade-node -config "$(HUB_CONFIG)"

rollback-node:        ## keep existing turns on their original executor
	./bin/lifeagent hub rollback-node -config "$(HUB_CONFIG)"

upgrade-all: upgrade-node  ## update both, leaving the launcher and link intact
	./bin/lifeagent hub upgrade -config "$(HUB_CONFIG)"

web:
	cd web && pnpm install --frozen-lockfile && pnpm build
	touch web/dist/.gitkeep   # vite empties dist/; keep the embed dir in git

test:
	$(GO) vet ./... && $(GO) test ./...

test-node-update:     ## real local processes, fixture tool, temporary installation
	@set -eu; root=$$(mktemp -d "$${TMPDIR:-/tmp}/moki.XXXXXXXX"); trap 'rm -rf "$$root"' EXIT; \
	$(GO) build -o "$$root/lifeagent" ./cmd/lifeagent; \
	python3 scripts/test-node-update.py "$$root/lifeagent"

.PHONY: test-windows-cross
test-windows-cross:    ## compile Windows tests on an external Mac worktree, without running them
	bash scripts/test-local.sh windows-cross

test-packages:
	@set -eu; root=$$(mktemp -d "$${TMPDIR:-/tmp}/moki.XXXXXXXX"); trap 'rm -rf "$$root"' EXIT; \
	for dir in pkg/*/; do \
		name=$$(basename "$$dir"); \
		mkdir -p "$$root/$$name/pkg"; \
		cp -R "$$dir" "$$root/$$name/pkg/$$name"; \
		case "$$name" in \
			hubupdate|nodeupdate) cp -R pkg/localproc "$$root/$$name/pkg/" ;; \
			agent|firststart|meegle|traediag) cp -R pkg/toolcmd "$$root/$$name/pkg/" ;; \
		esac; \
		awk '$$1 == "module" || $$1 == "go"' go.mod > "$$root/$$name/go.mod"; \
		if [ "$${GOOS:-}" = windows ]; then \
			case "$$name" in \
				desktop|hubupdate|nodeupdate|localproc) \
					awk '$$1 == "golang.org/x/sys" {print "require", $$1, $$2}' go.mod >> "$$root/$$name/go.mod"; \
					grep '^golang.org/x/sys ' go.sum > "$$root/$$name/go.sum" ;; \
			esac; \
			(cd "$$root/$$name" && GOWORK=off GOPROXY=off $(GO) test -mod=readonly -c -o test.exe "./pkg/$$name" && test -s test.exe); \
			echo "Compiled Windows tests for $$name"; \
		else \
			(cd "$$root/$$name" && GOWORK=off GOPROXY=off $(GO) test -mod=readonly -race ./...); \
		fi; \
	done

# Ignore generic AGENT and PROJECT inherited from an unrelated shell.
start: export LIFEAGENT_FIRST_TOOL := $(if $(findstring command line,$(origin AGENT)),$(AGENT))
start: export LIFEAGENT_FIRST_PROJECT := $(if $(findstring command line,$(origin PROJECT)),$(PROJECT))
start: build        ## first run, optionally AGENT=codex PROJECT=/absolute/git/root
	./bin/lifeagent init -source -agent "$$LIFEAGENT_FIRST_TOOL" -project "$$LIFEAGENT_FIRST_PROJECT"
	./bin/lifeagent -config config.yaml

windows:              ## portable Windows x64 zip from any build host
	python3 scripts/windows/bundle.py

bundle: build       ## zip for this OS and architecture
	sh scripts/local-bundle.sh

run: start            ## same local startup, reusing ./config.yaml when present

dev:                  ## backend only; run `cd web && pnpm dev` in another shell
	$(GO) run ./cmd/lifeagent init -source
	$(GO) run ./cmd/lifeagent -config config.yaml -debug

android:              ## Android App → android/app/build/outputs/apk/release/app-release.apk (needs JDK 17 + Android SDK, see docs/android.md)
	cd android && ./gradlew --console=plain assembleRelease

ios-source:            ## committed Xcode sources and the shared welcome images
	mkdir -p bin
	git archive --format=zip --prefix=life-agent-ios/ -o bin/life-agent-ios-source.zip HEAD \
		ios pkg/pairing/default-relay.txt scripts/ios-test.sh docs/ios.md docs/pairing.md docs/guide.md AGENTS.md \
		android/app/src/main/res/drawable-nodpi/sunset.png \
		android/app/src/main/res/drawable-nodpi/sunset_night.png

ios-test:
	sh scripts/ios-test.sh

android-test:
	cd android && ./gradlew --console=plain testDebugUnitTest lintRelease

clean:
	rm -rf bin web/dist/assets web/dist/index.html

.PHONY: test-local
test-local:
	bash scripts/test-local.sh
