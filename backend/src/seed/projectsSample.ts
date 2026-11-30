import { readFileSync } from 'node:fs';
import { hash } from '@node-rs/argon2';
import { prepareCollections, runInTransaction } from '../db.js';
import { asRecord, ValidationFailure } from '../lib/validation.js';
import { appModels } from '../modules/models.js';
import { upsertProfiles } from '../modules/master/accessProfiles/accessProfiles.repository.js';
import { validateProfilesFile } from '../modules/master/accessProfiles/accessProfilesFile.js';
import { validateManifest, type Manifest } from '../modules/master/moduleRegistry/manifest.js';
import { validateOrgRolesFile } from '../modules/master/orgRoles/orgRolesFile.js';
import { upsertUsers } from '../modules/master/users/users.repository.js';
import { validateUsersFile } from '../modules/master/users/usersFile.js';
import { upsertProjectsSample } from '../modules/projects/sampleData/projectsSample.repository.js';
import { validateProjectsSample } from '../modules/projects/sampleData/projectsSampleFile.js';
import { readManifestFiles } from './seedFiles.js';

export interface ProjectsSampleFiles {
  sample: unknown;
  manifests: unknown[];
  orgRoles: unknown;
}

export interface ProjectsSampleResult {
  usersCreated: number;
  profiles: number;
  projects: number;
  tasks: number;
}

const readJson = (relativePath: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../${relativePath}`, import.meta.url), 'utf8'));

export const readProjectsSampleFiles = (): ProjectsSampleFiles => ({
  sample: readJson('seed/projects-sample.json'),
  manifests: readManifestFiles(),
  orgRoles: readJson('seed/org-roles.json'),
});

function validManifests(rawManifests: unknown[]): Manifest[] {
  return rawManifests.map((raw, index) => {
    const result = validateManifest(raw);
    if (!result.ok) throw new ValidationFailure(`Seed manifest ${index + 1} is invalid`, result.errors);
    return result.value;
  });
}

/**
 * Loads the opt-in Project management sample: a reporting line, profiles for it, two clients with projects, and
 * tasks at every stage. It is kept out of `npm run seed` because the product ships no profiles. Run it after the
 * seed, which loads the org roles it uses. Safe to re-run: records are reset by id and passwords already set are kept.
 */
export async function seedProjectsSample(options: { files: ProjectsSampleFiles; password: string; nodeEnv: string }): Promise<ProjectsSampleResult> {
  if (options.nodeEnv === 'production') {
    throw new Error('The sample uses a shared demo password, so it refuses to run in production.');
  }

  const file = asRecord(options.files.sample);
  if (file.type !== 'projectsSample') {
    throw new ValidationFailure('Projects sample file is invalid', [{ path: 'type', message: 'must be "projectsSample"' }]);
  }
  const profiles = validateProfilesFile({ type: 'profiles', profiles: file.profiles }, validManifests(options.files.manifests));
  if (!profiles.ok) throw new ValidationFailure('Projects sample profiles are invalid', profiles.errors);
  const orgRoles = validateOrgRolesFile(options.files.orgRoles);
  if (!orgRoles.ok) throw new ValidationFailure('Seed org roles file is invalid', orgRoles.errors);
  const users = validateUsersFile(
    { type: 'users', users: file.users },
    { orgRoleIds: new Set(orgRoles.value.map((orgRole) => orgRole._id)), profileIds: new Set(profiles.value.map((profile) => profile._id)) },
  );
  if (!users.ok) throw new ValidationFailure('Projects sample people are invalid', users.errors);
  const sample = validateProjectsSample(file, new Set(users.value.map((user) => user.id)));
  if (!sample.ok) throw new ValidationFailure('Projects sample records are invalid', sample.errors);

  const passwordHash = await hash(options.password);
  await prepareCollections(appModels);

  return runInTransaction(async (session) => {
    await upsertProfiles(profiles.value, session);
    const { created } = await upsertUsers(users.value, passwordHash, session);
    await upsertProjectsSample(sample.value, session);
    return { usersCreated: created, profiles: profiles.value.length, projects: sample.value.projects.length, tasks: sample.value.tasks.length };
  });
}
