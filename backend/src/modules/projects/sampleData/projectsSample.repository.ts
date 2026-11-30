import type { ClientSession } from 'mongoose';
import { Client } from '../../master/models/client.js';
import { PointsEntry } from '../models/pointsEntry.js';
import { Project } from '../models/project.js';
import { Task } from '../models/task.js';
import { TaskCounter } from '../models/taskCounter.js';
import { TASK_COUNTER_ID } from '../task/task.repository.js';
import type { ProjectsSample } from './projectsSampleFile.js';

/** Puts each sample record back to what the file says, by id, and brings it back if it was deleted. */
function resetById<Row extends { _id: string }>(rows: Row[]) {
  return rows.map(({ _id, ...row }) => ({
    updateOne: { filter: { _id }, update: { $set: row, $unset: { deletedAt: 1, deletedBy: 1 } }, upsert: true },
  }));
}

/**
 * Writes the sample clients, projects and tasks. Points entries are only ever added, as in the app, and the task
 * counter is moved past the sample numbers so tasks created afterwards don't reuse them.
 */
export async function upsertProjectsSample(sample: ProjectsSample, session: ClientSession): Promise<void> {
  if (sample.clients.length > 0) await Client.bulkWrite(resetById(sample.clients), { session });
  if (sample.projects.length > 0) await Project.bulkWrite(resetById(sample.projects), { session });
  if (sample.tasks.length > 0) await Task.bulkWrite(resetById(sample.tasks), { session });
  if (sample.pointsEntries.length > 0) {
    await PointsEntry.bulkWrite(
      sample.pointsEntries.map(({ _id, ...entry }) => ({ updateOne: { filter: { _id }, update: { $setOnInsert: entry }, upsert: true } })),
      { session, timestamps: false },
    );
  }
  const highestNumber = Math.max(0, ...sample.tasks.map((task) => task.taskNumber));
  await TaskCounter.updateOne({ _id: TASK_COUNTER_ID }, { $max: { lastNumber: highestNumber } }, { upsert: true, session });
}
