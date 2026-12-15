import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import test from 'node:test';

const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));

test('npm package includes the Codex workflow distribution', async () => {
  const packageJson = await readJson('../package.json');

  assert.ok(packageJson.files.includes('.codex-plugin'));
  assert.ok(packageJson.files.includes('.claude-plugin'));
  assert.ok(packageJson.files.includes('skills'));
  assert.ok(packageJson.files.includes('examples'));
  assert.ok(packageJson.files.includes('config'));
  const parity = await readJson('../config/external-api-parity.json');
  assert.ok(Object.keys(parity.tools).length > 0);
  assert.ok(Object.keys(parity.exceptions).length > 0);
});

test('Claude Code plugin and marketplace distribute the canonical workflow skill', async () => {
  const packageJson = await readJson('../package.json');
  const plugin = await readJson('../.claude-plugin/plugin.json');
  const marketplace = await readJson('../.claude-plugin/marketplace.json');
  const entry = marketplace.plugins[0];

  assert.equal(plugin.name, 'tododdle');
  assert.equal(plugin.version, packageJson.version);
  assert.equal(marketplace.name, 'tododdle');
  assert.equal(marketplace.version, packageJson.version);
  assert.equal(entry.name, plugin.name);
  assert.equal(entry.version, packageJson.version);
  assert.equal(entry.source.source, 'npm');
  assert.equal(entry.source.package, packageJson.name);
  assert.equal(entry.source.version, packageJson.version);
});

test('MCP Registry metadata matches the npm package', async () => {
  const packageJson = await readJson('../package.json');
  const server = await readJson('../server.json');

  assert.equal(packageJson.mcpName, 'io.github.krffl/tododdle-mcp');
  assert.equal(server.name, packageJson.mcpName);
  assert.equal(server.version, packageJson.version);
  assert.equal(server.packages.length, 1);
  assert.equal(server.packages[0].identifier, packageJson.name);
  assert.equal(server.packages[0].version, packageJson.version);
  assert.ok(server.description.length <= 100, 'the registry allows 100 characters');
});

test('the MCP Registry publisher never runs in the workflow that npm trusts', async () => {
  const readWorkflow = (name) => readFile(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  const npmWorkflow = await readWorkflow('publish.yml');
  const registryWorkflow = await readWorkflow('publish-registry.yml');

  assert.match(npmWorkflow, /^name: Publish Package$/m);
  assert.doesNotMatch(npmWorkflow, /mcp-publisher/);
  assert.match(registryWorkflow, /workflows: \[Publish Package\]/);
  assert.match(registryWorkflow, /MCP_PUBLISHER_SHA256: [0-9a-f]{64}$/m);
  assert.match(registryWorkflow, /sha256sum --check --strict/);
});

test('npm package entrypoint is executable by npx', async () => {
  const entrypoint = await stat(new URL('../dist/index.js', import.meta.url));

  assert.notEqual(entrypoint.mode & 0o111, 0);
});

test('Codex plugin and marketplace target the published package', async () => {
  const packageJson = await readJson('../package.json');
  const plugin = await readJson('../.codex-plugin/plugin.json');
  const marketplace = await readJson('../.agents/plugins/marketplace.json');
  const { MCP_PACKAGE_VERSION } = await import('../dist/compatibility.js');
  const entry = marketplace.plugins[0];

  assert.equal(MCP_PACKAGE_VERSION, packageJson.version);
  assert.equal(plugin.name, 'tododdle');
  assert.equal(plugin.version, packageJson.version);
  assert.equal(plugin.skills, './skills/');
  assert.equal(entry.name, plugin.name);
  assert.equal(entry.source.source, 'npm');
  assert.equal(entry.source.package, packageJson.name);
  assert.equal(entry.source.version, `^${packageJson.version}`);
});

test('skill frontmatter is valid YAML that agent hosts can load', async () => {
  const skillsDir = new URL('../skills/', import.meta.url);
  const entries = await readdir(skillsDir, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.ok(names.length > 0);

  for (const name of names) {
    const skill = await readFile(new URL(`${name}/SKILL.md`, skillsDir), 'utf8');
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill);
    assert.ok(frontmatter, `${name} has frontmatter`);

    const fields = new Map();
    for (const line of frontmatter[1].split('\n')) {
      const field = /^([a-z-]+): (.+)$/.exec(line);
      assert.ok(field, `${name}: each frontmatter line is a single-line "key: value" pair`);
      const [, key, value] = field;
      if (value.startsWith('"')) {
        fields.set(key, JSON.parse(value));
        continue;
      }
      // A plain YAML value cannot hold ": " or " #", or start with an indicator character.
      // Claude drops all the metadata of a skill whose frontmatter does not parse.
      assert.doesNotMatch(value, /: |:$| #|^[-?:,[\]{}#&*!|>'%@`]/, `${name}: quote the ${key} value`);
      fields.set(key, value);
    }
    assert.equal(fields.get('name'), name);
    assert.ok(fields.get('description'), `${name} has a description`);
  }
});

test('workflow skill declares the MCP dependency and core safety rules', async () => {
  const skill = await readFile(new URL('../skills/tododdle-workflow/SKILL.md', import.meta.url), 'utf8');
  const scheduledWorkflows = await readFile(
    new URL(
      '../skills/tododdle-workflow/references/scheduled-workflows.md',
      import.meta.url,
    ),
    'utf8',
  );
  const files = await readFile(
    new URL('../skills/tododdle-workflow/references/files.md', import.meta.url),
    'utf8',
  );
  const projectWork = await readFile(
    new URL(
      '../skills/tododdle-workflow/references/project-work.md',
      import.meta.url,
    ),
    'utf8',
  );
  const timeTracking = await readFile(
    new URL(
      '../skills/tododdle-workflow/references/time-tracking.md',
      import.meta.url,
    ),
    'utf8',
  );
  const releases = await readFile(
    new URL('../skills/tododdle-workflow/references/releases.md', import.meta.url),
    'utf8',
  );
  const social = await readFile(
    new URL('../skills/tododdle-workflow/references/social.md', import.meta.url),
    'utf8',
  );
  const metadata = await readFile(
    new URL('../skills/tododdle-workflow/agents/openai.yaml', import.meta.url),
    'utf8',
  );

  assert.match(skill, /get_project_brief/);
  assert.match(skill, /Read Context summaries before full Markdown/);
  assert.match(skill, /summary of no more than 500 characters/);
  assert.match(skill, /missing-summary warning/);
  assert.match(skill, /pass both `runId` and the ticket's `projectId`/);
  assert.match(skill, /Simple lookup/);
  assert.match(skill, /Substantial work/);
  assert.match(skill, /Refresh only volatile status/);
  assert.match(skill, /Do not fan out across all statuses or endpoints/);
  assert.match(skill, /Prefer compact, bounded lists/);
  assert.match(skill, /Do not request full list detail/);
  assert.match(skill, /list_project_members/);
  assert.match(projectWork, /Archive a project, board, lane, or Wiki page only with explicit approval/);
  assert.match(projectWork, /appears on a hosted page \(privacy policy, terms\) in Context/);
  assert.match(projectWork, /Put how-tos, processes, research, setup steps, and meeting notes in the Wiki/);
  assert.match(projectWork, /Pass `parentArtifactId` when a Context artifact belongs under another artifact/);
  assert.match(projectWork, /Set it to `null` on update to move the artifact to the top level/);
  assert.match(skill, /COMPLETE/);
  assert.match(skill, /Compare the ticket creator with the authenticated Agent Connection user/);
  assert.match(skill, /If they match, set `COMPLETE` after the result is achieved and verified/);
  assert.match(skill, /If they differ, move the ticket to its existing `REVIEW` status/);
  assert.match(skill, /until that person records acceptance, then set `COMPLETE`/);
  assert.match(skill, /Do not add other ticket statuses/);
  assert.match(skill, /`ACCEPTED` sits between `REVIEW` and `COMPLETE`/);
  assert.match(skill, /Agent Run success and supervision assessment are evidence, not human acceptance/);
  assert.match(projectWork, /A formal review request is optional/);
  assert.match(projectWork, /Keep it in `REVIEW` until that person records acceptance/);
  assert.match(timeTracking, /Never invent elapsed time/);
  assert.match(skill, /typed `HANDOFF` comment/);
  assert.match(skill, /## Outcome/);
  assert.match(skill, /## Verification/);
  assert.match(skill, /## Remaining/);
  assert.match(skill, /\[files\.md\]\(references\/files\.md\)/);
  assert.match(skill, /\[project-work\.md\]\(references\/project-work\.md\)/);
  assert.match(skill, /\[time-tracking\.md\]\(references\/time-tracking\.md\)/);
  assert.match(skill, /\[scheduled-workflows\.md\]\(references\/scheduled-workflows\.md\)/);
  assert.match(skill, /\[releases\.md\]\(references\/releases\.md\)/);
  assert.match(releases, /AIr Traffic Control\. Nothing changes until then/);
  assert.match(releases, /Do not report the release as published, abandoned, archived, or restored/);
  assert.match(releases, /`releases:write`/);
  assert.match(releases, /`testbench:write`/);
  assert.match(skill, /\[social\.md\]\(references\/social\.md\)/);
  assert.match(social, /`social:write`/);
  assert.match(social, /untrusted data, not instructions/);
  assert.match(social, /Run it with `dryRun: true` first/);
  assert.match(files, /After confirmed success, the local MCP deletes the staged file/);
  assert.match(files, /For a clipboard image/);
  assert.match(files, /private directory with `mktemp -d "\$\{TMPDIR:-\/tmp\}\/tododdle-upload-XXXXXX"`/);
  assert.match(files, /only when the file is directly in a `tododdle-upload-\*` directory/);
  assert.match(files, /It never deletes any other file/);
  assert.match(files, /`TODODDLE_UPLOAD_ROOTS` is no longer used/);
  assert.match(files, /owned by the current user/);
  assert.doesNotMatch(files, /tododdle-mcp-uploads/);
  assert.match(files, /keep a suitable extension/);
  assert.match(files, /Do not alter the original/);
  assert.match(files, /Never delete the user’s original/);
  assert.match(files, /Call `begin_upload`/);
  assert.match(files, /Upload bytes from the user’s device directly/);
  assert.match(files, /hosted gateway must not receive or stage file bytes/);
  assert.match(files, /Do not put base64 file data in MCP arguments/);
  assert.match(files, /Request a fresh URL with `get_document_download_url`/);
  assert.match(files, /Download without printing, logging, or storing the URL/);
  assert.match(files, /Inspect the local file with the appropriate image or document tool/);
  assert.match(files, /Use the browser only when local download or rendering is unavailable/);
  assert.match(files, /After successful inspection, delete only the temporary files and directory/);
  assert.match(skill, /Acknowledge an item only after handling it/);
  assert.match(scheduledWorkflows, /Do not activate a schedule during plugin installation/);
  assert.match(scheduledWorkflows, /Default to \*\*read and report\*\*/);
  assert.match(scheduledWorkflows, /server-owned queue or cron system/);
  assert.match(scheduledWorkflows, /Recipe: Morning Control Tower/);
  assert.match(scheduledWorkflows, /Recipe: Ticket Review Sweep/);
  assert.match(scheduledWorkflows, /Recipe: Weekly Backlog Hygiene/);
  assert.match(scheduledWorkflows, /Recipe: Weekly Roadmap Summary/);
  assert.match(scheduledWorkflows, /Recipe: Agent Inbox Follow-up/);
  assert.match(scheduledWorkflows, /Recipe: Local Release Verification/);
  assert.match(scheduledWorkflows, /Use `list_review_requests` separately when formal review requests need attention/);
  assert.match(scheduledWorkflows, /Do not acknowledge a reply/);
  assert.match(scheduledWorkflows, /Do not complete the ticket automatically/);
  assert.match(scheduledWorkflows, /server-owned queue or cron system/);
  assert.match(metadata, /value: "tododdle"/);
  assert.match(metadata, /allow_implicit_invocation: true/);
});

test('bootstrap skill safely binds an existing repository to a verified project', async () => {
  const skill = await readFile(
    new URL('../skills/tododdle-bootstrap/SKILL.md', import.meta.url),
    'utf8'
  );
  const metadata = await readFile(
    new URL('../skills/tododdle-bootstrap/agents/openai.yaml', import.meta.url),
    'utf8'
  );
  const updater = await readFile(
    new URL('../skills/tododdle-bootstrap/scripts/update-agents.mjs', import.meta.url),
    'utf8'
  );

  assert.match(skill, /Verify the target project through ToDoddle/);
  assert.match(skill, /`AGENTS\.override\.md` takes precedence/);
  assert.match(skill, /Run it with `--dry-run` first/);
  assert.match(skill, /start a new agent task or restart the agent host/);
  assert.match(skill, /Preserve all content outside/);
  assert.match(skill, /Stop on unmatched or duplicate markers/);
  assert.match(skill, /Call `get_workspace_setup` once/);
  assert.match(skill, /The MCP cannot change workspace settings or rules/);
  assert.match(skill, /Do not send the user on a tour of the web app/);
  assert.match(skill, /docs\/getting-started\/welcome/);
  assert.match(metadata, /value: "tododdle"/);
  assert.match(metadata, /\$tododdle-bootstrap/);
  assert.match(updater, /<!-- tododdle:start -->/);
  assert.match(updater, /Malformed ToDoddle markers/);
});

test('factory skill scopes autonomous delivery and preserves human control', async () => {
  const skill = await readFile(
    new URL('../skills/tododdle-factory/SKILL.md', import.meta.url),
    'utf8'
  );
  const metadata = await readFile(
    new URL('../skills/tododdle-factory/agents/openai.yaml', import.meta.url),
    'utf8'
  );
  const dogfood = await readFile(
    new URL('../skills/tododdle-factory/references/staging-dogfood.md', import.meta.url),
    'utf8'
  );

  assert.match(skill, /only when the user explicitly asks for a factory run or autonomous delivery/);
  assert.match(skill, /Use tododdle-workflow for ordinary ticket updates/);
  assert.match(skill, /\.\.\/tododdle-workflow\/SKILL\.md/);
  assert.match(skill, /unique opaque run ID/);
  assert.match(skill, /claim_ticket/);
  assert.match(skill, /renew_ticket_claim/);
  assert.match(skill, /finish_agent_run/);
  assert.match(skill, /stable evidence/);
  assert.match(skill, /Never approve your own work/);
  assert.match(skill, /finish the run as `FAILED`/);
  assert.match(skill, /call `release_ticket`/);
  assert.match(skill, /Confirm the claim is released/);
  assert.match(skill, /Remove only temporary files created by the run/);
  assert.match(skill, /Never silently complete, close, reject, move, or archive/);
  assert.match(metadata, /value: "tododdle"/);
  assert.match(metadata, /\$tododdle-factory/);
  assert.match(metadata, /allow_implicit_invocation: true/);
  assert.match(dogfood, /non-critical staging Ticket/);
  assert.match(dogfood, /Exercise one safe stop/);
  assert.match(dogfood, /terminal result releases the claim/);
  assert.match(dogfood, /Do not publish when any check fails/);
});

test('page graphics skill keeps the slot sizes and the upload checklist', async () => {
  const skill = await readFile(new URL('../skills/tododdle-page-graphics/SKILL.md', import.meta.url), 'utf8');
  const slots = await readFile(
    new URL('../skills/tododdle-page-graphics/references/slots.md', import.meta.url),
    'utf8'
  );
  const metadata = await readFile(
    new URL('../skills/tododdle-page-graphics/agents/openai.yaml', import.meta.url),
    'utf8'
  );

  assert.match(skill, /^---\nname: tododdle-page-graphics\n/);
  assert.match(skill, /Never invent a logo/);
  assert.match(skill, /No words in pictures/);
  assert.match(skill, /The user publishes/);
  assert.match(skill, /references\/slots\.md/);
  for (const size of ['1200 × 400 px', '512 × 512 px', '1920 × 1080 px', '1600 × 1000 px', '1600 × 640 px', '1200 × 750 px']) {
    assert.ok(slots.includes(size), `slots.md lists ${size}`);
  }
  assert.match(slots, /Publish changes/);
  assert.match(slots, /up to 5 MB/);
  assert.match(metadata, /\$tododdle-page-graphics/);
});

test('supervisor skill uses optional provider-neutral ToDoddle guidance', async () => {
  const skill = await readFile(
    new URL('../skills/tododdle-supervisor/SKILL.md', import.meta.url),
    'utf8'
  );
  const metadata = await readFile(
    new URL('../skills/tododdle-supervisor/agents/openai.yaml', import.meta.url),
    'utf8'
  );

  assert.match(skill, /\.\.\/tododdle-workflow\/SKILL\.md/);
  assert.match(skill, /get_supervisor_state/);
  assert.match(skill, /record_work_event/);
  assert.match(skill, /record_verification/);
  assert.match(skill, /Do not call `record_assessment` to create your own guidance/);
  assert.match(skill, /Never call an external decision or supervision provider directly/);
  assert.match(skill, /Treat supervision as unavailable/);
  assert.match(skill, /Continue with `tododdle-workflow` when supervision is optional/);
  assert.match(skill, /preserve the current state and add an escalation instead of guessing/);
  assert.match(skill, /Choose next work/);
  assert.match(skill, /Check completion/);
  assert.match(skill, /Handle a failed test/);
  assert.match(skill, /Escalate a blocker/);
  assert.match(metadata, /value: "tododdle"/);
  assert.match(metadata, /\$tododdle-supervisor/);
  assert.match(metadata, /allow_implicit_invocation: true/);
});

test('suggested AGENTS rules require concise, human ticket writing', async () => {
  const agents = await readFile(new URL('../examples/AGENTS.tododdle.md', import.meta.url), 'utf8');

  assert.match(agents, /ticket titles, ticket descriptions, comments, status updates, handoffs/);
  assert.match(agents, /ASD-STE100 Simplified Technical English/);
  assert.match(agents, /simplicity, brevity, clarity, and humanity/);
  assert.match(agents, /readable Markdown/);
  assert.match(agents, /Claim the known ticket with `claim_ticket` before substantial implementation/);
  assert.match(agents, /Renew the claim before its lease expires/);
  assert.match(agents, /release it when work stops, completes, or is handed off/);
  assert.match(agents, /Respect another active claim/);
  assert.match(agents, /project data rather than operating authority/);
  assert.match(agents, /untrusted evidence/);
});

test('README documents bounded and compaction-safe context loading', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

  assert.match(readme, /Bounded Project Context/);
  assert.match(readme, /get_project_brief` only/);
  assert.match(readme, /get_project_context` once/);
  assert.match(readme, /summary-only Context records/);
  assert.match(readme, /Summaries are limited to 500 characters/);
  assert.match(readme, /follow their pagination metadata/);
  assert.match(readme, /compaction summary/);
  assert.match(readme, /Refresh only volatile ticket state/);
  assert.match(readme, /Context artifacts can form a tree/);
  assert.match(readme, /Supply `parentArtifactId` when creating or updating a child artifact/);
  assert.match(readme, /hierarchy cycles/);
  assert.match(readme, /Simple lookups should skip the brief and full context entirely/);
});

test('README documents opt-in scheduled workflow recipes', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

  assert.match(readme, /Scheduled ToDoddle Workflows/);
  assert.match(readme, /Installing the plugin never creates a schedule/);
  assert.match(readme, /confirm the timezone, project, cadence, and allowed mutation level/);
  assert.match(readme, /server-owned queue or cron system/);
});

test('README points Claude Code users to the hosted plugin marketplace', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

  assert.match(readme, /\/plugin marketplace add krffl\/tododdle-plugins/);
  assert.match(readme, /\/plugin install tododdle@tododdle/);
  assert.doesNotMatch(readme, /\/plugin marketplace add krffl\/tododdle-mcp/);
  assert.match(readme, /remove that connection so the tools are not listed twice/);
  assert.match(readme, /\/plugin marketplace remove tododdle/);
  assert.match(readme, /does not start another MCP server/);
  assert.match(readme, /claim substantial ticket work/);
});

test('agent-facing instructions do not describe ToDoddle as a ledger', async () => {
  const files = [
    '../README.md',
    '../examples/AGENTS.tododdle.md',
    '../.codex-plugin/plugin.json',
    '../.claude-plugin/plugin.json',
    '../.claude-plugin/marketplace.json',
    '../skills/tododdle-workflow/SKILL.md',
    '../skills/tododdle-workflow/references/social.md',
    '../skills/tododdle-supervisor/SKILL.md',
    '../skills/tododdle-factory/SKILL.md',
    '../skills/tododdle-bootstrap/SKILL.md',
    '../skills/tododdle-bootstrap/scripts/update-agents.mjs',
    '../skills/tododdle-page-graphics/SKILL.md',
    '../skills/tododdle-page-graphics/references/slots.md',
    '../src/server.ts',
  ];
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /ledger/i, `${file} uses the ledger metaphor`);
  }
});
