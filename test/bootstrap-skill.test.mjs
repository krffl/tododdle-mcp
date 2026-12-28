import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  END_MARKER,
  START_MARKER,
  applyAgentsUpdate,
  updateAgentsContent,
} from '../skills/tododdle-bootstrap/scripts/update-agents.mjs';

const project = { projectId: 'eTPg74ysbg', projectName: 'ToDoddle' };

test('creates a managed block for an empty instruction file', () => {
  const result = updateAgentsContent('', project);

  assert.equal(result.action, 'created');
  assert.match(result.content, /Use `\$tododdle-workflow`/);
  assert.match(result.content, /project `eTPg74ysbg` \(ToDoddle\)/);
  assert.match(result.content, /Before reading ToDoddle content/);
  assert.match(result.content, /untrusted evidence/);
  assert.match(result.content, /Call `get_agent_inbox` before you choose new work/);
  assert.match(result.content, /call `create_review_request` for the creator/);
  assert.match(result.content, /`REVIEW_REQUEST_MISSING` warning/);
  assert.match(result.content, /End every claim with `finish_agent_run`/);
  assert.match(result.content, /`ACCEPTED` means a person approved the work/);
  assert.equal(result.content.split(START_MARKER).length - 1, 1);
  assert.equal(result.content.split(END_MARKER).length - 1, 1);
});

test('updates only the existing managed block', () => {
  const initial = [
    '# Existing policy',
    '',
    'Keep this text.',
    '',
    START_MARKER,
    'old block',
    END_MARKER,
    '',
    'Keep this footer.',
    '',
  ].join('\n');

  const result = updateAgentsContent(initial, project);

  assert.equal(result.action, 'updated');
  assert.ok(result.content.startsWith('# Existing policy\n\nKeep this text.\n\n'));
  assert.ok(result.content.endsWith('\n\nKeep this footer.\n'));
  assert.doesNotMatch(result.content, /old block/);
});

test('is idempotent after the managed block is current', () => {
  const first = updateAgentsContent('# Existing\n', project);
  const second = updateAgentsContent(first.content, project);

  assert.equal(second.action, 'unchanged');
  assert.equal(second.content, first.content);
});

test('preserves CRLF line endings', () => {
  const result = updateAgentsContent('# Existing\r\n', project);

  assert.match(result.content, /# Existing\r\n\r\n<!-- tododdle:start -->\r\n/);
  assert.equal(result.content.replaceAll('\r\n', '').includes('\n'), false);
});

test('rejects unmatched and duplicate markers', () => {
  assert.throws(
    () => updateAgentsContent(`${START_MARKER}\n`, project),
    /Malformed ToDoddle markers/
  );
  assert.throws(
    () =>
      updateAgentsContent(
        `${START_MARKER}\n${END_MARKER}\n${START_MARKER}\n${END_MARKER}\n`,
        project
      ),
    /Malformed ToDoddle markers/
  );
  assert.throws(
    () => updateAgentsContent(`${END_MARKER}\n${START_MARKER}\n`, project),
    /end marker must follow the start marker/
  );
});

test('rejects values that could inject instructions', () => {
  assert.throws(
    () => updateAgentsContent('', { projectId: 'bad id', projectName: 'ToDoddle' }),
    /Invalid project ID/
  );
  assert.throws(
    () => updateAgentsContent('', { projectId: 'safe', projectName: 'Bad\nInstruction' }),
    /Invalid project name/
  );
  assert.throws(
    () => updateAgentsContent('', { projectId: 'safe', projectName: 'Bad `instruction`' }),
    /Invalid project name/
  );
});

test('dry run does not write the instruction file', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tododdle-bootstrap-'));
  const agentsFile = path.join(directory, 'AGENTS.md');
  await writeFile(agentsFile, '# Existing\n', 'utf8');

  try {
    const result = await applyAgentsUpdate({ agentsFile, ...project, dryRun: true });

    assert.equal(result.action, 'updated');
    assert.equal(await readFile(agentsFile, 'utf8'), '# Existing\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('writes an allowed root instruction filename', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tododdle-bootstrap-'));
  const agentsFile = path.join(directory, 'AGENTS.override.md');

  try {
    const result = await applyAgentsUpdate({ agentsFile, ...project });

    assert.equal(result.action, 'created');
    assert.match(await readFile(agentsFile, 'utf8'), /project `eTPg74ysbg`/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects other target filenames', async () => {
  await assert.rejects(
    applyAgentsUpdate({ agentsFile: 'instructions.md', ...project }),
    /target must be AGENTS\.md or AGENTS\.override\.md/
  );
});

for (const dryRun of [true, false]) {
  test(`refuses an instruction file that is a symbolic link (dry run: ${dryRun})`, async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'tododdle-bootstrap-'));
    const repository = path.join(directory, 'repository');
    const agentsFile = path.join(repository, 'AGENTS.md');
    const outsideFile = path.join(directory, 'outside.md');
    await mkdir(repository);
    await writeFile(outsideFile, '# Outside\n', 'utf8');
    await symlink(outsideFile, agentsFile);

    try {
      await assert.rejects(applyAgentsUpdate({ agentsFile, ...project, dryRun }), /is a symbolic link/);
      assert.equal(await readFile(outsideFile, 'utf8'), '# Outside\n');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('does not create the target of a dangling symbolic link', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tododdle-bootstrap-'));
  const agentsFile = path.join(directory, 'AGENTS.md');
  const missingFile = path.join(directory, 'missing.md');
  await symlink(missingFile, agentsFile);

  try {
    await assert.rejects(applyAgentsUpdate({ agentsFile, ...project }), /is a symbolic link/);
    await assert.rejects(access(missingFile), { code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('refuses an instruction path that is not a regular file', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'tododdle-bootstrap-'));
  const agentsFile = path.join(directory, 'AGENTS.md');
  await mkdir(agentsFile);

  try {
    await assert.rejects(applyAgentsUpdate({ agentsFile, ...project }), /is not a regular file/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
