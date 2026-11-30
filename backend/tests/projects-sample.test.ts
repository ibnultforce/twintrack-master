import { describe, expect, it } from 'vitest';
import { ValidationFailure } from '../src/lib/validation.js';
import { User } from '../src/modules/master/models/user.js';
import { PointsEntry } from '../src/modules/projects/models/pointsEntry.js';
import { Project } from '../src/modules/projects/models/project.js';
import { Task } from '../src/modules/projects/models/task.js';
import { TaskCounter } from '../src/modules/projects/models/taskCounter.js';
import { pointsForHours } from '../src/modules/projects/task/taskLifecycle.js';
import { seedDatabase } from '../src/seed/seedDatabase.js';
import { readSeedFiles } from '../src/seed/seedFiles.js';
import { readProjectsSampleFiles, seedProjectsSample, type ProjectsSampleFiles } from '../src/seed/projectsSample.js';
import { useTestDatabase } from './helpers/database.js';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const loadSample = (files: ProjectsSampleFiles = readProjectsSampleFiles()) =>
  seedProjectsSample({ files, password: 'demo1234', nodeEnv: 'test' });

describe('Project management sample', () => {
  useTestDatabase();

  it('loads a reporting line, profiles, projects and tasks on top of the seed', async () => {
    await seedDatabase({ files: readSeedFiles(), password: 'demo1234', nodeEnv: 'test' });
    const result = await loadSample();
    expect(result.usersCreated).toBeGreaterThan(0);

    const developer = await User.findById('u_pm_dev_1').lean();
    expect(developer).toMatchObject({ managerId: 'u_pm_team_lead', profileId: 'ap_pm_sample_developer' });
    expect((await User.findById('u_pm_team_lead').lean())?.managerId).toBe('u_pm_manager');
    expect((await User.findById('u_pm_manager').lean())?.managerId).toBe('u_pm_ceo');
    expect(await Project.countDocuments({ _id: /^pj_sample_/ })).toBe(result.projects);

    const done = await Task.findById('tk_sample_01').lean();
    expect(done).toMatchObject({ status: 'done', assignedDevId: 'u_pm_dev_1', pointValue: pointsForHours(done!.approvedHours!) });
    expect(await PointsEntry.findOne({ taskId: 'tk_sample_01', reason: 'task_approved' }).lean()).toMatchObject({ userId: 'u_pm_dev_1', points: done!.pointValue });

    const highestNumber = Math.max(...(await Task.find().lean()).map((task) => task.taskNumber));
    expect((await TaskCounter.findById('task').lean())?.lastNumber).toBeGreaterThanOrEqual(highestNumber);
  });

  it('can be re-run without duplicating anything', async () => {
    await loadSample();
    const entries = await PointsEntry.countDocuments();
    const again = await loadSample();
    expect(again.usersCreated).toBe(0);
    expect(await PointsEntry.countDocuments()).toBe(entries);
  });

  it('refuses a task given to someone outside its project, and writes nothing', async () => {
    const files = clone(readProjectsSampleFiles());
    const sample = files.sample as { tasks: { assignedDevId: string }[] };
    sample.tasks[0]!.assignedDevId = 'u_pm_ceo';
    await expect(loadSample(files)).rejects.toThrow(ValidationFailure);
    expect(await User.countDocuments()).toBe(0);
  });

  it('refuses to run in production', async () => {
    await expect(seedProjectsSample({ files: readProjectsSampleFiles(), password: 'x', nodeEnv: 'production' })).rejects.toThrow(/production/);
  });
});
