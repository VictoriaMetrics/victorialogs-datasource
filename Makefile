PKG_PREFIX := https://github.com/VictoriaMetrics/victorialogs-datasource

DATEINFO_TAG ?= $(shell date -u +'%Y%m%d%H%M%S')
BUILDINFO_TAG ?= $(shell echo $$(git describe --long --all | tr '/' '-')$$( \
	      git diff-index --quiet HEAD -- || echo '-dirty-'$$(git diff-index -u HEAD | openssl sha1 | cut -d' ' -f2 | cut -c 1-8)))

PKG_TAG ?= $(shell git tag -l --points-at HEAD)
ifeq ($(PKG_TAG),)
PKG_TAG := $(BUILDINFO_TAG)
endif

PLUGIN_ID=victoriametrics-logs-datasource
DRILLDOWN_APP_ID=victoriametrics-logsdrilldown-app
APP_NAME=victoriametrics_logs_backend_plugin

GO_BUILDINFO = -X 'github.com/grafana/grafana-plugin-sdk-go/build.buildInfoJSON={\"time\":${DATEINFO_TAG},\"id\":\"${PLUGIN_ID}\",\"version\":\"${BUILDINFO_TAG}\",\"branch\":\"${PKG_TAG}\"}'

.PHONY: $(MAKECMDGOALS)

frontend-package-base-image:
	docker build -t frontent-builder-image -f Dockerfile $(shell pwd)

frontend-build: frontend-package-base-image
	mkdir -p .npm .cache && \
	chown -R $(shell id -u):$(shell id -g) .npm .cache && \
	docker run --rm \
		-v "$(shell pwd):/$(PLUGIN_ID)" \
		-v "$(shell pwd)/.yarn:/.yarn" \
		-v "$(shell pwd)/.npm:/.npm" \
		-v "$(shell pwd)/.cache:/.cache" \
		-w /$(PLUGIN_ID) \
		--user $(shell id -u):$(shell id -g) \
		--env YARN_CACHE_FOLDER="/$(PLUGIN_ID)/.cache" \
		--env GRAFANA_ACCESS_POLICY_TOKEN=$$GRAFANA_ACCESS_POLICY_TOKEN \
		--entrypoint=/bin/bash \
		frontent-builder-image -c "yarn install --frozen-lockfile && yarn build && yarn sign --distDir plugins/$(PLUGIN_ID) && \
			{ yarn sign --distDir plugins/$(DRILLDOWN_APP_ID) || echo 'WARNING: $(DRILLDOWN_APP_ID) is not signed'; }"

app-via-docker-local:
	$(eval OS := $(shell docker run $(GO_BUILDER_IMAGE) go env GOOS))
	$(eval ARCH := $(shell docker run $(GO_BUILDER_IMAGE) go env GOARCH))
	$(MAKE) app-via-docker-$(OS)-$(ARCH)

vl-backend-plugin-build: mage
	$(MAGE) -v

vl-backend-plugin-build-e2e: mage
	$(MAGE) -v build:linux build:linuxARM64

vl-e2e-build: vl-backend-plugin-build-e2e
	yarn install --immutable && yarn build && yarn playwright install chromium

vl-e2e-test:
	@test -f plugins/$(PLUGIN_ID)/plugin.json && ls plugins/$(PLUGIN_ID)/$(APP_NAME)_linux_* >/dev/null 2>&1 || { \
		echo "The plugin is not built in plugins/$(PLUGIN_ID), run 'make vl-e2e-build' first"; \
		exit 1; \
	}
	docker compose -f docker-compose.e2e.yaml up -d && yarn e2e; \
	status=$$?; \
	docker compose -f docker-compose.e2e.yaml down; \
	exit $$status

vl-frontend-plugin-build: frontend-build

vl-plugin-build-local: vl-frontend-plugin-build app-via-docker-local

vl-plugin-build: vl-backend-plugin-build vl-frontend-plugin-build

vl-plugin-pack: vl-plugin-build
	mkdir -p dist && \
	for id in $(PLUGIN_ID) $(DRILLDOWN_APP_ID); do \
		name=$$id-$(PKG_TAG) && \
		tar -C plugins -czf dist/$$name.tar.gz ./$$id && \
		(cd plugins && zip -q -r ../dist/$$name.zip ./$$id) && \
		sha1sum dist/$$name.zip > dist/$${name}_checksums_zip.txt && \
		sha1sum dist/$$name.tar.gz > dist/$${name}_checksums_tar.gz.txt || exit 1; \
	done

vl-plugin-cleanup:
	rm -rf ./$(PLUGIN_ID) plugins

vl-plugin-release: \
	vl-plugin-pack \
	vl-plugin-cleanup

build-release:
	git checkout $(TAG) && $(MAKE) vl-plugin-release

golang-test:
	go test ./pkg/... ./cmd/...

golang-test-race:
	go test -race ./pkg/... ./cmd/...

lint: golangci-lint
	$(GOLANGCI_LINT) run ./pkg/... ./cmd/...

fmt:
	gofmt -l -w -s ./pkg ./cmd

vet:
	go vet ./pkg/... ./cmd/...

check-all: fmt vet golangci-lint

# Rewrites the VictoriaLogs compatibility table of README.md from
# pkg/vlcompat/requirements.go.
readme-compat:
	go run ./cmd/readme-compat

vl-plugin-check: vl-plugin-release plugincheck2
	rm -rf node_modules
	$(eval PACKAGE_NAME := $(PLUGIN_ID)-$(PKG_TAG)) \
	$(PLUGINCHECK2) \
		-config $(shell pwd)/plugincheck.yaml \
		-sourceCodeUri file://$(shell pwd)/ \
		"$(shell pwd)/dist/${PACKAGE_NAME}.zip"
	$(PLUGINCHECK2) \
		-config $(shell pwd)/plugincheck.yaml \
		"$(shell pwd)/dist/$(DRILLDOWN_APP_ID)-$(PKG_TAG).zip"

vl-plugin-vuln-check: plugincheck2
	scripts/plugin-vuln-check.sh $(PLUGINCHECK2) $(PLUGIN_ID)

LOCALBIN ?= $(shell pwd)/bin
$(LOCALBIN):
	mkdir -p $(LOCALBIN)

PLUGINCHECK2 = $(LOCALBIN)/plugincheck2-$(PLUGINCHECK2_VERSION)
MAGE = $(LOCALBIN)/mage-$(MAGE_VERSION)
GOLANGCI_LINT = $(LOCALBIN)/golangci-lint-$(GOLANGCI_LINT_VERSION)

# The lines below are updated by Renovate, see .github/renovate.json5.
# renovate: datasource=github-releases depName=grafana/plugin-validator extractVersion=^plugin-validator/(?<version>v\d+\.\d+\.\d+)$
PLUGINCHECK2_VERSION = v0.57.7
# renovate: datasource=github-releases depName=magefile/mage
MAGE_VERSION = v1.17.2
# renovate: datasource=github-releases depName=golangci/golangci-lint
GOLANGCI_LINT_VERSION = v2.16.0

.PHONY: plugincheck2
plugincheck2: $(PLUGINCHECK2)
$(PLUGINCHECK2):
	scripts/install-plugincheck2.sh $(PLUGINCHECK2_VERSION) $@

.PHONY: mage
mage: $(MAGE)
$(MAGE): $(LOCALBIN)
	$(call go-install-tool,$(MAGE),github.com/magefile/mage,$(MAGE_VERSION))

.PHONY: golangci-lint
golangci-lint: $(GOLANGCI_LINT) ## Download golangci-lint locally if necessary.
$(GOLANGCI_LINT): $(LOCALBIN)
	$(call go-install-tool,$(GOLANGCI_LINT),github.com/golangci/golangci-lint/v2/cmd/golangci-lint,$(GOLANGCI_LINT_VERSION))

# go-install-tool will 'go install' any package with custom target and name of binary, if it doesn't exist
# $1 - target path with name of binary (ideally with version)
# $2 - package url which can be installed
# $3 - specific version of package
define go-install-tool
@[ -f $(1) ] || { \
set -e; \
package=$(2)@$(3) ;\
echo "Downloading $${package}" ;\
GOBIN=$(LOCALBIN) go install $${package} ;\
mv "$$(echo "$(1)" | sed "s/-$(3)$$//")" $(1) || echo "move not needed" ;\
}
endef
