import { z } from 'zod';
import { fieldErrors, type FieldError, type Validated } from '../../../lib/validation.js';
import type { ClientDoc } from '../../master/models/client.js';
import type { PointsEntryDoc } from '../models/pointsEntry.js';
import type { ProjectDoc } from '../models/project.js';
import { TASK_KINDS, TASK_STATUSES, type TaskDoc } from '../models/task.js';
import { pointsForHours, revertPenaltyFor } from '../task/taskLifecycle.js';

const id = z.string().regex(/^[A-Za-z0-9_-]+$/, 'must be letters, numbers, hyphens and underscores');
const day = z.iso.date('must be a date, such as 2026-12-01').transform((value) => new Date(value));
const moment = z.iso.datetime('must be a date and time, such as 2026-12-01T09:00:00Z').transform((value) => new Date(value));
const hours = z.number().min(0, 'must be zero or more');

const clientRowSchema = z.strictObject({
  id,
  name: z.string().trim().min(1, 'is required'),
  initials: z.string().trim().min(1).optional(),
  contactEmail: z.email('must be a valid email address').optional(),
});

const projectRowSchema = z.strictObject({
  id,
  name: z.string().trim().min(1, 'is required'),
  description: z.string().optional(),
  clientId: z.string().optional(),
  leadId: z.string().min(1, 'is required'),
  memberIds: z.array(z.string()).default([]),
  totalAllocatedHours: hours.optional(),
  deadline: day.optional(),
});

const taskRowSchema = z.strictObject({
  id,
  taskNumber: z.number().int().positive(),
  projectId: z.string().min(1, 'is required'),
  kind: z.enum(TASK_KINDS).default('development'),
  title: z.string().trim().min(1, 'is required'),
  description: z.string().optional(),
  assignedDevId: z.string().min(1, 'is required'),
  tlId: z.string().min(1, 'is required'),
  status: z.enum(TASK_STATUSES),
  dueDate: day.optional(),
  estimatedHours: hours,
  actualHours: hours.optional(),
  approvedHours: hours.optional(),
  billable: z.boolean().default(true),
  startedAt: moment.optional(),
  completedAt: moment.optional(),
  approvedBy: z.string().optional(),
  approvedAt: moment.optional(),
  revertCount: z.number().int().min(0).default(0),
  paused: z.boolean().default(false),
  resumedAt: moment.optional(),
  accumulatedSeconds: z.number().int().min(0).default(0),
  qaId: z.string().optional(),
  qaEstimatedHours: hours.optional(),
  qaResumedAt: moment.optional(),
  cancelledBy: z.string().optional(),
  cancelledAt: moment.optional(),
});

type TaskRow = z.infer<typeof taskRowSchema>;

export type SampleClient = Pick<ClientDoc, '_id' | 'name'> & Partial<Pick<ClientDoc, 'initials' | 'contactEmail'>>;
export type SampleProject = Pick<ProjectDoc, '_id' | 'name' | 'leadId' | 'memberIds'> &
  Partial<Pick<ProjectDoc, 'description' | 'clientId' | 'totalAllocatedHours' | 'deadline'>>;
export type SampleTask = Omit<TaskRow, 'id'> & Pick<TaskDoc, '_id' | 'pointValue' | 'referencedTaskIds'>;
export type SamplePointsEntry = Omit<PointsEntryDoc, 'createdAt'> & { createdAt: Date };

export interface ProjectsSample {
  clients: SampleClient[];
  projects: SampleProject[];
  tasks: SampleTask[];
  pointsEntries: SamplePointsEntry[];
}

function parseRows<Schema extends z.ZodType>(schema: Schema, rows: unknown, path: string, errors: FieldError[]): z.infer<Schema>[] {
  if (!Array.isArray(rows)) {
    errors.push({ path, message: 'must be a list' });
    return [];
  }
  const parsedRows: z.infer<Schema>[] = [];
  rows.forEach((row: unknown, index: number) => {
    const parsed = schema.safeParse(row);
    if (parsed.success) parsedRows.push(parsed.data);
    else errors.push(...fieldErrors(parsed.error.issues, `${path}.${index}`));
  });
  return parsedRows;
}

/** Points follow the same rules as the app: the estimate until approval, then the approved hours. */
const pointValueOf = (task: TaskRow) =>
  pointsForHours(task.status === 'done' && task.approvedHours !== undefined ? task.approvedHours : task.estimatedHours);

/** The points entries the app would have written to reach each task's status: approval gives, each revert takes a share. */
function pointsEntriesFor(task: TaskRow, pointValue: number): SamplePointsEntry[] {
  const entries: SamplePointsEntry[] = [];
  const base = { taskId: task.id, projectId: task.projectId, createdBy: task.approvedBy ?? task.tlId };
  if (task.status === 'done' && task.approvedAt) {
    entries.push({ ...base, _id: `pe_${task.id}_approved`, userId: task.assignedDevId, points: pointValue, reason: 'task_approved', createdAt: task.approvedAt });
  }
  const penalty = revertPenaltyFor(pointsForHours(task.estimatedHours));
  for (let revert = 1; revert <= task.revertCount && penalty > 0; revert += 1) {
    entries.push({ ...base, _id: `pe_${task.id}_revert_${revert}`, userId: task.assignedDevId, points: -penalty, reason: 'revert_penalty', createdAt: task.startedAt ?? new Date(0) });
  }
  return entries;
}

function crossCheck(sample: Omit<ProjectsSample, 'pointsEntries'>, personIds: Set<string>): FieldError[] {
  const errors: FieldError[] = [];
  const clientIds = new Set(sample.clients.map((client) => client._id));
  const projectsById = new Map(sample.projects.map((project) => [project._id, project]));
  const checkPerson = (personId: string | undefined, path: string) => {
    if (personId !== undefined && !personIds.has(personId)) errors.push({ path, message: `"${personId}" is not a seeded person` });
  };

  sample.projects.forEach((project, index) => {
    if (project.clientId && !clientIds.has(project.clientId)) errors.push({ path: `projects.${index}.clientId`, message: `client "${project.clientId}" is not in this file` });
    checkPerson(project.leadId, `projects.${index}.leadId`);
    project.memberIds.forEach((memberId, memberIndex) => checkPerson(memberId, `projects.${index}.memberIds.${memberIndex}`));
  });

  const seenNumbers = new Set<number>();
  sample.tasks.forEach((task, index) => {
    const path = `tasks.${index}`;
    if (seenNumbers.has(task.taskNumber)) errors.push({ path: `${path}.taskNumber`, message: `${task.taskNumber} is used twice` });
    seenNumbers.add(task.taskNumber);
    const project = projectsById.get(task.projectId);
    if (!project) {
      errors.push({ path: `${path}.projectId`, message: `project "${task.projectId}" is not in this file` });
      return;
    }
    // Same rule as the app: tasks go only to the project's lead or its members.
    const team = new Set([project.leadId, ...project.memberIds]);
    if (!team.has(task.assignedDevId)) errors.push({ path: `${path}.assignedDevId`, message: 'must be the project lead or a member' });
    for (const field of ['tlId', 'approvedBy', 'qaId', 'cancelledBy'] as const) checkPerson(task[field], `${path}.${field}`);
    if (task.status === 'done' && (task.approvedHours === undefined || !task.approvedAt)) {
      errors.push({ path, message: 'a done task needs approvedHours and approvedAt' });
    }
  });
  return errors;
}

/** Checks the clients, projects and tasks of the sample file against the people seeded with them. */
export function validateProjectsSample(file: Record<string, unknown>, personIds: Set<string>): Validated<ProjectsSample> {
  const errors: FieldError[] = [];
  const clients = parseRows(clientRowSchema, file.clients, 'clients', errors).map(({ id: clientId, ...client }) => ({ _id: clientId, ...client }));
  const projects = parseRows(projectRowSchema, file.projects, 'projects', errors).map(({ id: projectId, ...project }) => ({ _id: projectId, ...project }));
  const taskRows = parseRows(taskRowSchema, file.tasks, 'tasks', errors);
  const tasks = taskRows.map(({ id: taskId, ...task }, index) => ({
    _id: taskId,
    ...task,
    pointValue: pointValueOf(taskRows[index]!),
    referencedTaskIds: [],
  }));
  if (errors.length > 0) return { ok: false, errors };

  errors.push(...crossCheck({ clients, projects, tasks }, personIds));
  if (errors.length > 0) return { ok: false, errors };

  const pointsEntries = taskRows.flatMap((task, index) => pointsEntriesFor(task, tasks[index]!.pointValue));
  return { ok: true, value: { clients, projects, tasks, pointsEntries } };
}
