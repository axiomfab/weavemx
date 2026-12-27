# Changelog

All notable changes to WeaveMAS are documented in this file.

## [1.3.0](https://github.com/axiomfab/weavemx/compare/v1.2.0...v1.3.0) (2026-12-27)


### Features

* **mcp:** support agent reset via weave_init(reset: true) for fresh review rounds ([#36](https://github.com/axiomfab/weavemx/issues/36)) ([e1765cf](https://github.com/axiomfab/weavemx/commit/e1765cff5dedf297e2da776c125e0a23ab7af5b3))
* wrap up WeaveMX UI font and spacing shrink by 25% due to 12px root font-siz… ([f418053](https://github.com/axiomfab/weavemx/commit/f4180539c9c309ae609a0d447cc8c23f192befd7))


### Bug Fixes

* **adapters,grammar:** make shellNote OS-neutral, export PROVISIONED_STATES, and align stage_orchestrator contracts ([#54](https://github.com/axiomfab/weavemx/issues/54)) ([07f6e88](https://github.com/axiomfab/weavemx/commit/07f6e88bfeb6504a4b9f9124b80bbe15733dd672))
* **adapters:** align OpenAI Codex adapter with .agents/skills, TOML agents, and Codex CLI tools (Fixes [#65](https://github.com/axiomfab/weavemx/issues/65)) ([416f794](https://github.com/axiomfab/weavemx/commit/416f794c1293cc68be08afdd99b74640448aa98f))
* **adapters:** emit harness-native trigger rules, Cursor weave-agent.mdc paths, and single-level subagent execution (Fixes [#66](https://github.com/axiomfab/weavemx/issues/66)) ([3d6fc66](https://github.com/axiomfab/weavemx/commit/3d6fc66a225985f2551a32c63728134fad7f051c))
* **adapters:** enforce --check on --out-dir, clean stale dist files, add --help, and sync schema validation (Fixes [#75](https://github.com/axiomfab/weavemx/issues/75)) ([0c1eb95](https://github.com/axiomfab/weavemx/commit/0c1eb95eab93b237e4eb26bc96ffc3246e8aba6c))
* **adapters:** quote YAML 1.2 protocol descriptions and harden parseAdapterFrontmatter (Fixes [#64](https://github.com/axiomfab/weavemx/issues/64)) ([85d29ab](https://github.com/axiomfab/weavemx/commit/85d29ab08b157645ed7a2e6726b067dcdf8e9ef6))
* **adapters:** remove non-agy identifier leaks, fix resume grammar, and support multi-stage compaction recovery (Fixes [#76](https://github.com/axiomfab/weavemx/issues/76)) ([2447ce6](https://github.com/axiomfab/weavemx/commit/2447ce6abd395283829a14b798465145d4943096))
* **adapters:** template and bundle weave-authoring reference playbooks across harnesses ([#51](https://github.com/axiomfab/weavemx/issues/51)) ([87d9624](https://github.com/axiomfab/weavemx/commit/87d96248d5c9a7651a176ea8f1e82fdf50cb2b13))
* **ci:** replace Node 21+ --test glob with cross-platform Node 18/20/22+ test runner ([e76b425](https://github.com/axiomfab/weavemx/commit/e76b4253116208c655f8e991202c6fdc5b400fdf))
* **core:** fix dir-target output bypass, awaiting_review promotion, legacy deliverable migration, and weaveRead checks (Fixes [#63](https://github.com/axiomfab/weavemx/issues/63)) ([d85a51a](https://github.com/axiomfab/weavemx/commit/d85a51a537039c31c37a8978b4d74daecd7ef685))
* **core:** handle ancestor directories named agents and context slugs named runs/output (Fixes [#62](https://github.com/axiomfab/weavemx/issues/62)) ([5b06067](https://github.com/axiomfab/weavemx/commit/5b0606715a0ae4e3f4894f7514d95b4f33ba50bd))
* **discovery,status:** standardize nested agent_id derivation across discovery, verify, and UI indexing ([#48](https://github.com/axiomfab/weavemx/issues/48)) ([c5b37ae](https://github.com/axiomfab/weavemx/commit/c5b37ae22a0a7839d3577c21af06ca1b142674cb))
* **discovery:** read complete weave.md frontmatter beyond 1KB with UTF-8 boundary safety ([#46](https://github.com/axiomfab/weavemx/issues/46)) ([3f95ecf](https://github.com/axiomfab/weavemx/commit/3f95ecf9936d6d850a77bb46926a45ddf391274a))
* **docs:** fix broken nested stage links, guard optional sidecar-kit assets, and align anti-ui-slop playbooks (Fixes [#83](https://github.com/axiomfab/weavemx/issues/83)) ([db95c09](https://github.com/axiomfab/weavemx/commit/db95c09093cbf719eaa2de718a44f2513e02c821))
* **examples,protocols:** replace phantom image-generator in KidsWiki illustrator and clarify aliased input reads ([#52](https://github.com/axiomfab/weavemx/issues/52)) ([851cf2c](https://github.com/axiomfab/weavemx/commit/851cf2c0ec35bbfd58f55fba3691f4447f0bab02))
* **frontmatter:** escape YAML scalars and validate agent initial status in weaveInit ([#47](https://github.com/axiomfab/weavemx/issues/47)) ([f5e4b8e](https://github.com/axiomfab/weavemx/commit/f5e4b8e2e0813a659010b1d83ed0ff1010a5462b))
* **frontmatter:** handle empty frontmatter, 4-dash lines, bare null scalars, flow arrays, and 4KB chunk boundaries (Fixes [#71](https://github.com/axiomfab/weavemx/issues/71)) ([24c21b4](https://github.com/axiomfab/weavemx/commit/24c21b45dc76e020e9c25dca0511bb07e499b33e))
* **mcp,discovery:** tighten TOOLS schema, handle explicit-null arguments, and match filter_status on segment boundaries (Fixes [#72](https://github.com/axiomfab/weavemx/issues/72)) ([f309d32](https://github.com/axiomfab/weavemx/commit/f309d323b95cd77e436ee87ae2a44dc98076765c))
* **mcp:** handle all JSON-RPC 2.0 notifications silently, load package.json version, and support symlink entrypoints ([#53](https://github.com/axiomfab/weavemx/issues/53)) ([76f39f8](https://github.com/axiomfab/weavemx/commit/76f39f88ed1b23cb8e2d53db610edc25584e87f9))
* **packaging:** pre-validate cursor mcp.json with BOM/atomic writes, harden VSIX zip bounds, and allow release VSIX rerun (Fixes [#82](https://github.com/axiomfab/weavemx/issues/82)) ([eda539f](https://github.com/axiomfab/weavemx/commit/eda539f552e8924b78454224be4467df60f46adf))
* **panel,vscode-viewer:** support external git worktree selection, media, watchers, and relative context resolution (Fixes [#70](https://github.com/axiomfab/weavemx/issues/70)) ([ca94cc3](https://github.com/axiomfab/weavemx/commit/ca94cc3b04e79346738b2828758e232d126e20af))
* **panel,vscode-viewer:** sync live VS Code color themes, block CSS backslash escapes, and clear manual override on host theme-change (Fixes [#80](https://github.com/axiomfab/weavemx/issues/80)) ([e5d9706](https://github.com/axiomfab/weavemx/commit/e5d97060c2005f8db930a4adfc7fefbfc575461c))
* **panel:** propagate workspaceUri/contextDir and resolve worktree media ([#34](https://github.com/axiomfab/weavemx/issues/34)) ([2af39db](https://github.com/axiomfab/weavemx/commit/2af39db516cdb0b3c721e37ea09e441f35f33522))
* **panel:** substitute path vars in outputs, allow in-context relative media paths, and harden stage/agent discovery (Fixes [#78](https://github.com/axiomfab/weavemx/issues/78)) ([4541f0e](https://github.com/axiomfab/weavemx/commit/4541f0e3a0c95a693b490a4c701407917841ce13))
* **path-resolver,grammar,verify:** use hBcsafe path variable replacer, support colons in parseInputEntry, disallow status whitespace, and harden weaveVerify (Fixes [#74](https://github.com/axiomfab/weavemx/issues/74)) ([7db79f5](https://github.com/axiomfab/weavemx/commit/7db79f5ea07b4ca1d52450e9959c0032049d3125))
* **protocols:** align static DFG verifier and agent authoring playbooks with strict agentDir input resolution (Fixes [#67](https://github.com/axiomfab/weavemx/issues/67)) ([8b8fb35](https://github.com/axiomfab/weavemx/commit/8b8fb35cb209be96e7139bf119acf43bc3872afc))
* **provisioner:** strictly forbid expanding RUN_DIR or PROJECT_DIR in inputs/outputs ([#37](https://github.com/axiomfab/weavemx/issues/37)) ([dc1ffb4](https://github.com/axiomfab/weavemx/commit/dc1ffb4067628889af0d15e051f6cc81d6bca298))
* **resolver,status:** harden inferLookupRoots, multi-wildcard output promotion, and segment-boundary status checks ([#49](https://github.com/axiomfab/weavemx/issues/49)) ([f0edcfd](https://github.com/axiomfab/weavemx/commit/f0edcfde39cc3ce412057254b3fa1456dd31db05))
* **security:** block dangling symlink escapes, reject symlinked weave.md, and write atomically (Fixes [#59](https://github.com/axiomfab/weavemx/issues/59)) ([80d1ae4](https://github.com/axiomfab/weavemx/commit/80d1ae43ac2ba0d78d909ebd11d7f656453b1d14))
* **security:** enforce isPathWithinRoot boundary containment in resolveAgentOutputs and checkAgentInputs ([#42](https://github.com/axiomfab/weavemx/issues/42)) ([1d84efe](https://github.com/axiomfab/weavemx/commit/1d84efef9e4444be4b6b3fd5623b951b7b9b0940))
* **security:** enforce MCP sandbox containment on weave_init reset and output promotions ([#43](https://github.com/axiomfab/weavemx/issues/43)) ([09ddcc6](https://github.com/axiomfab/weavemx/commit/09ddcc68798481bad57b8e95edddc63ffa080f57))
* **security:** escape frontmatter chip fields in agent_panel.js and add sidecar CSP ([#41](https://github.com/axiomfab/weavemx/issues/41)) ([cae5bb1](https://github.com/axiomfab/weavemx/commit/cae5bb1fce92c0ba7014698a0213b26e73e016a0))
* **security:** harden weaveInit(reset: true) subtree/manifest guards and exclude weave.md from wildcard outputs (Fixes [#61](https://github.com/axiomfab/weavemx/issues/61)) ([b002ccb](https://github.com/axiomfab/weavemx/commit/b002ccbc92ab578e82ea18dbbdeccbe8497a523a))
* **security:** lock sidecar workspaceUri, preserve conversation_id, and bundle offline tailwind.css ([#44](https://github.com/axiomfab/weavemx/issues/44)) ([8365886](https://github.com/axiomfab/weavemx/commit/8365886a91984c8b7cb25859b889433e67a8e569))
* **security:** prevent workspace root escalation to $HOME or filesystem root across core, sidecar, and VS Code viewer (Fixes [#60](https://github.com/axiomfab/weavemx/issues/60)) ([531718e](https://github.com/axiomfab/weavemx/commit/531718ee7637bdb9382491fa1039e5e4e487cd3b))
* **security:** restrict weave_read mirror_to to orchestrator and harden mirrorOutputFiles (Fixes [#58](https://github.com/axiomfab/weavemx/issues/58)) ([dc0851e](https://github.com/axiomfab/weavemx/commit/dc0851ec22ddca071cea8563b5a589c98731c307))
* **sidecar:** harden checkAgentInputs, cap large text previews, add .svg to BINARY_EXTS, and support HTTP Range media reads (Fixes [#69](https://github.com/axiomfab/weavemx/issues/69)) ([9eb23c5](https://github.com/axiomfab/weavemx/commit/9eb23c5fe4707d977408c4b93c5bf88351f8e604))
* **status,discovery:** harden verdict extraction, disambiguate multi-stage agent_id, and guard directory paths (Fixes [#73](https://github.com/axiomfab/weavemx/issues/73)) ([c6ab6b4](https://github.com/axiomfab/weavemx/commit/c6ab6b4534eb211f06246d4aab311519623489f0))
* **ui,cli:** harden UI type/a11y edge cases, CLI argv/symlink checks, and bounded frontmatter reads (Fixes [#84](https://github.com/axiomfab/weavemx/issues/84)) ([3a2c94d](https://github.com/axiomfab/weavemx/commit/3a2c94ddd198b38a5f9b5e6a9d25191873d430b2))
* **ui,viewer:** bust media cache on mtime, watch deliverables, escape special multi-output names, and scan legacy output/ ([#50](https://github.com/axiomfab/weavemx/issues/50)) ([06b21e8](https://github.com/axiomfab/weavemx/commit/06b21e8b4e41c4d7124b53e7627f36e5178d83af))
* **ui:** fix narrow-pane responsive layout for stepper, badges, and toolbars ([#32](https://github.com/axiomfab/weavemx/issues/32)) ([ed2d65e](https://github.com/axiomfab/weavemx/commit/ed2d65ed092f69e597a39c38d439f57f4853384f))
* **ui:** fix RuntimeTracker backtick/timer bugs and HeaderBar DOM leak and optgroup sync (Fixes [#79](https://github.com/axiomfab/weavemx/issues/79)) ([a6af052](https://github.com/axiomfab/weavemx/commit/a6af0526f67e8c7c9e11798f95332edfe465c395))
* **ui:** guard refreshData against stale polls, isolate run UI state, revoke Blob URLs, and validate webviewUri schemes (Fixes [#77](https://github.com/axiomfab/weavemx/issues/77)) ([59bda63](https://github.com/axiomfab/weavemx/commit/59bda63186e285e44e43f2b35564e243620a2ad3))
* **ui:** rename sidecar/panel label from WeaveMX UI to WeaveMX ([#31](https://github.com/axiomfab/weavemx/issues/31)) ([00f54fc](https://github.com/axiomfab/weavemx/commit/00f54fc3581f1c50a9f98e74a4a2a5a81681c278))
* **ui:** replace inline onclick/onkeydown stepper and retry attributes with CSP-safe event listeners ([#45](https://github.com/axiomfab/weavemx/issues/45)) ([243017d](https://github.com/axiomfab/weavemx/commit/243017da2af89f7135d172b7f73a41db44a143c1))
* **vscode-viewer:** coalesce disk crawls, sync raw markdown target, and guard openViewer (Fixes [#81](https://github.com/axiomfab/weavemx/issues/81)) ([7929327](https://github.com/axiomfab/weavemx/commit/79293275613829b70565d4a237230fbb5b20528b))
* **vsix:** set workspace ExtensionKind and strip leading dots in OPC Content_Types.xml (Fixes [#68](https://github.com/axiomfab/weavemx/issues/68)) ([1f9cdc3](https://github.com/axiomfab/weavemx/commit/1f9cdc3a769ba33c2c0937aab47d876595a89c36))

## [1.2.0](https://github.com/axiomfab/weavemx/compare/v1.1.0...v1.2.0) (2026-11-26)


### Features

* add canonical harness adapter generator for multi-platform portability ([#24](https://github.com/axiomfab/weavemx/issues/24)) ([ecc4bdc](https://github.com/axiomfab/weavemx/commit/ecc4bdcdf72db248119bf44291392fa9c1a4872a))
* align MCP tool, skill names, and KidsWiki example with paper ([#22](https://github.com/axiomfab/weavemx/issues/22)) ([0feca33](https://github.com/axiomfab/weavemx/commit/0feca33af8590726db9e9946d4c397505f97d5ad))
* **cursor:** add Cursor adapter authoring rule, installer script, and KidsWiki smoke test ([#25](https://github.com/axiomfab/weavemx/issues/25)) ([b504180](https://github.com/axiomfab/weavemx/commit/b5041805195840e3457c08d97d6dcb5d0efe24e8))
* **ui:** align sidecar panel with native Antigravity host theme (Option A, [#27](https://github.com/axiomfab/weavemx/issues/27)) ([992d3a4](https://github.com/axiomfab/weavemx/commit/992d3a49a27cfab3b37494eb2d762d65d8a64019))
* **ui:** polish dark palette, muted stepper rail, neutral file chips, and SVG icons ([#20](https://github.com/axiomfab/weavemx/issues/20)) ([1d4273b](https://github.com/axiomfab/weavemx/commit/1d4273b397a8fda140e0a8488b5d55f9e867251c))
* **viewer:** build VS Code Custom Editor extension for weave.md ([#23](https://github.com/axiomfab/weavemx/issues/23)) ([db7f95e](https://github.com/axiomfab/weavemx/commit/db7f95efcf51764e042b9901bc29b8fdc18f905f))
* wrap up Rename WeaveMAS to WeaveMX (Multi-agent eXecution) across plugin, skills,… ([8137403](https://github.com/axiomfab/weavemx/commit/81374033670313321426f40c8aedd0b9877bde66))

## [1.1.0](https://github.com/axiomfab/weavemas-agy/compare/v1.0.0...v1.1.0) (2026-11-23)


### Features

* add inputs frontmatter contract and streamline weave skills ([b8144e2](https://github.com/axiomfab/weavemas-agy/commit/b8144e2850cca4e5ce59140e5fef0b53ed59f357))
* add runtime tracking, enforce minimal frontmatter contract, and update authoring guidelines ([31872ac](https://github.com/axiomfab/weavemas-agy/commit/31872acfcbe1ce1e6847bd3d0afa206228249a43))
* add WeaveMAS real-time observer UI sidecar, branding logo, and test suites ([6eedfc6](https://github.com/axiomfab/weavemas-agy/commit/6eedfc63b36d9c186eeaf63107cb7850ab5728e5))
* **agent:** centralize ZUE, batching, direct shell execution, and fail-fast in weave-core-agent ([c1d9106](https://github.com/axiomfab/weavemas-agy/commit/c1d910639f8537bd2a19385f866bfa11895865ff))
* **authoring,sidecar:** add stageless pipeline panel support and outcome revision guide ([8670563](https://github.com/axiomfab/weavemas-agy/commit/86705633b0dda2cb474aee3edc3bf52b0f31819d))
* **mcp,orchestrator:** add batch status_init support and update execution guidelines ([5de1217](https://github.com/axiomfab/weavemas-agy/commit/5de1217cce4e762493d3dba62be90e020f9d0191))
* **mcp:** add status_read tool and update orchestrator skills ([656110a](https://github.com/axiomfab/weavemas-agy/commit/656110adbbbc4c58168de719e95f545bfcc3d9fa))
* **panel:** bold timestamps and color-coded status badges in updates tab ([109f04a](https://github.com/axiomfab/weavemas-agy/commit/109f04a80c031666ff769c698993ab075600726b))
* **panel:** frontmatter-only status view, human-readable log timestamps, and stage timers ([2b1ed1f](https://github.com/axiomfab/weavemas-agy/commit/2b1ed1fcc36dde764a766448b977074cb66ad122))
* **panel:** input file verification badges and duration formatting for in_progress states ([d4ae1e5](https://github.com/axiomfab/weavemas-agy/commit/d4ae1e576bf33c21a8912e3bd008876355a888fd))
* **panel:** yellow text color for in_progress states and borderless status text in updates tab ([fe6608b](https://github.com/axiomfab/weavemas-agy/commit/fe6608be3f32b301d749a6eb5f077c56af3f8a97))
* **paths:** add explicit path variables and standardize orchestrator operations ([fdb3f8f](https://github.com/axiomfab/weavemas-agy/commit/fdb3f8f072b2a750ecfe4b79351ff2ab27ad4b0a))
* **r5:** add lean stage_orchestrator and per-stage sub-orchestration ([#11](https://github.com/axiomfab/weavemas-agy/issues/11)) ([1a1f703](https://github.com/axiomfab/weavemas-agy/commit/1a1f703ceb86e3825a13ede74d7d8d9cc3439300))
* **r6:** enforce zero-copy review gates and add MCP mirror_to ([#12](https://github.com/axiomfab/weavemas-agy/issues/12)) ([7d65e5f](https://github.com/axiomfab/weavemas-agy/commit/7d65e5f7c6fd228cd881dcbbb0925e08ec58b9e6))
* **r7:** inline weavemas_weave MCP tool schemas and trim startup skill reads ([#13](https://github.com/axiomfab/weavemas-agy/issues/13)) ([be443a2](https://github.com/axiomfab/weavemas-agy/commit/be443a22cc0a3cff71239e208e61cb716f999c3f))
* **r8:** enforce concise 1-line subagent acks and batch weave_read ([#14](https://github.com/axiomfab/weavemas-agy/issues/14)) ([629d3a1](https://github.com/axiomfab/weavemas-agy/commit/629d3a1e02231520fe0e16613be4f68c9b9defae))
* refactor orchestrator into microskills + MCP discovery and remove 'role' frontmatter key ([#5](https://github.com/axiomfab/weavemas-agy/issues/5)) ([f6109a0](https://github.com/axiomfab/weavemas-agy/commit/f6109a0906e1c053efc515b44710edb048f88a9d))
* standardize pipeline execution directory to runs/&lt;slug&gt;/ ([a97588d](https://github.com/axiomfab/weavemas-agy/commit/a97588d281f74cb6b821529be8fac23999132a5a))
* **status:** add awaiting_review orchestrator state and yellow-green UI stage indicator ([#7](https://github.com/axiomfab/weavemas-agy/issues/7)) ([f920c50](https://github.com/axiomfab/weavemas-agy/commit/f920c5062a852cf5f73ac7c0e8ab403f241a0c17))
* **status:** stage-first [&lt;stage&gt;/]&lt;state&gt;[/&lt;detail&gt;] grammar, guard orchestrator weave.md, fix UI stage stepper ([#8](https://github.com/axiomfab/weavemas-agy/issues/8)) ([5e7ff9d](https://github.com/axiomfab/weavemas-agy/commit/5e7ff9df0ab133f94e54c18e86415b4e4ea4eb45))
* support output port bindings in ## Agents with automatic MCP promotion ([acc782b](https://github.com/axiomfab/weavemas-agy/commit/acc782b30dba40e63da526b4288749940e6a751c))
* **ui:** add collapsible stage panels and enhance input verification ([14e07cd](https://github.com/axiomfab/weavemas-agy/commit/14e07cddfd307328c7aa4a38e155cdc2ed59824d))
* **ui:** add git worktree detection and optgroup badge to runs selector ([6759d63](https://github.com/axiomfab/weavemas-agy/commit/6759d638aebcb3ae7b6024dbdc22442abb7a07b7))
* **ui:** add light/dark layout toggle with persisted preference (R4) ([6543c19](https://github.com/axiomfab/weavemas-agy/commit/6543c1964aeee94668bd6d92129baf6adb49a39e))
* **ui:** add status.md viewer tab to agent panel cards ([84d5bd5](https://github.com/axiomfab/weavemas-agy/commit/84d5bd593cb1b9b6c9cb413f1f10282c68bc96a7))
* **ui:** enable output copy/paste and embedded image/audio/video previews ([1cd17ab](https://github.com/axiomfab/weavemas-agy/commit/1cd17ab282d05da0cbacd4aef7c6a78d6c0646da))
* **ui:** extract HeaderBar component and streamline panel containers ([a14dbf0](https://github.com/axiomfab/weavemas-agy/commit/a14dbf0537d6ac8a4a10a3a18aa168be64f79ff9))
* **ui:** simplify header into flat native agy section ([#6](https://github.com/axiomfab/weavemas-agy/issues/6)) ([e075616](https://github.com/axiomfab/weavemas-agy/commit/e075616da9999f8d9e9ed61cff54a15bd1fce1dd))
* **ui:** support Solony worktree discovery and directory symlinks in sidecar panel ([bc87ee7](https://github.com/axiomfab/weavemas-agy/commit/bc87ee7bae18d403dab8fb2cf7d9ea655b29e41b))
* **verification:** add bilateral parameter verification and named alias contract matching ([97012b1](https://github.com/axiomfab/weavemas-agy/commit/97012b17a6e49d1d9b55014577e9ca5c5b48e800))
* **verify:** add 3-tier path resolution, pending inputs, wildcards, and static verification protocol ([59788f4](https://github.com/axiomfab/weavemas-agy/commit/59788f40b25228ad8b276233f5141e8326f46e5c))
* **weave:** persist worker conversation_id in weave.md (R9, [#15](https://github.com/axiomfab/weavemas-agy/issues/15)) ([75f1953](https://github.com/axiomfab/weavemas-agy/commit/75f1953f8d7576701dc613212397a433eeacbcd1))


### Bug Fixes

* **mcp:** align status_read with status.md schema and support expected deliverable matching ([cb8fb18](https://github.com/axiomfab/weavemas-agy/commit/cb8fb1879883b3e25b3c23eabfca73da0cbe4f29))
* **provisioner:** grant explicit view_file and write_to_file tool permissions ([95c54d3](https://github.com/axiomfab/weavemas-agy/commit/95c54d37197e3978f6420fb0c524834d1eb4a716))
* **runtime:** exclude user input and review waiting time from stage duration ([e4637d6](https://github.com/axiomfab/weavemas-agy/commit/e4637d627fa910b67f7e19143a264b1e187ec420))
* **status:** enforce strict absolute path validation on status MCP tooling ([2caecae](https://github.com/axiomfab/weavemas-agy/commit/2caecae2a01f312070906d548a212741c5cfe740))
* **status:** simplify statusRead to return exact frontmatter fields (status, role, deliverable, type, updated_at) ([a952164](https://github.com/axiomfab/weavemas-agy/commit/a95216469ef0cca84199d211702d17d05cd80ce4))
* **ui:** eliminate timer drift and second skipping with continuous millisecond tracking ([f77c358](https://github.com/axiomfab/weavemas-agy/commit/f77c358e6180912dfcaf00954c84038537840d3a))
* **ui:** enforce light/dark theme surfaces over runtime Tailwind and update roadmap ([4abae6a](https://github.com/axiomfab/weavemas-agy/commit/4abae6a3c2a50846d0d6d6d0b4b73d32a7ce1972))
* **ui:** remove elapsed time labels from pipeline stepper view ([c43ae26](https://github.com/axiomfab/weavemas-agy/commit/c43ae265412d458af384aa50bf63ad6a3f8175a2))
* **verification:** make - Parameters: none optional when agent requires no parameters ([f6c0c11](https://github.com/axiomfab/weavemas-agy/commit/f6c0c11371dcbfe1e3bf3f7dd0e61f372246f4f5))
* **weave-authoring:** enforce explicit runtime parameter declarations and strict contract match validation ([857db82](https://github.com/axiomfab/weavemas-agy/commit/857db82499050b3b38bff48bd320fb4a6b5543ee))

## [1.0.0] - 2026-11-23

- Initial public release of WeaveMAS (`weavemas_weave` MCP server, `weave-authoring` / `weave-core-orchestrator` / `weave-core-agent` skills, `provisioner` & `stage_orchestrator` agents, and the `WeaveMAS UI` sidecar).
