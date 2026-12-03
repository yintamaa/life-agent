GO      ?= go
export GOTOOLCHAIN ?= go1.27.2

.PHONY: build web test run dev clean android android-test

build: web            ## build frontend + single binary bin/lifeagent
	$(GO) build -o bin/lifeagent ./cmd/lifeagent

web:
	cd web && pnpm install --frozen-lockfile && pnpm build
	touch web/dist/.gitkeep   # vite empties dist/; keep the embed dir in git

test:
	$(GO) vet ./... && $(GO) test ./...

run: build            ## run with ./config.yaml
	./bin/lifeagent -config config.yaml

dev:                  ## backend only; run `cd web && pnpm dev` in another shell
	$(GO) run ./cmd/lifeagent -config config.yaml -debug

android:              ## Android App → android/app/build/outputs/apk/release/app-release.apk (needs JDK 17 + Android SDK, see docs/android.md)
	cd android && ./gradlew --console=plain assembleRelease

android-test:
	cd android && ./gradlew --console=plain testDebugUnitTest lintRelease

clean:
	rm -rf bin web/dist/assets web/dist/index.html
