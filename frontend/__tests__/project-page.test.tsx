import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectDetailPage from '../app/(app)/projects/[id]/page';
import { ApiError, apiFetch } from '../lib/api';
import { io } from 'socket.io-client';

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'proj-1' }),
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('../lib/api', () => {
  const actual = jest.requireActual('../lib/api');
  return { ...actual, apiFetch: jest.fn() };
});

jest.mock('socket.io-client', () => ({
  io: jest.fn(),
}));

const mockedApiFetch = apiFetch as jest.Mock;
const mockedIo = io as jest.Mock;

const project = {
  id: 'proj-1',
  organizationId: 'org-1',
  name: 'Website Redesign',
  description: 'New marketing site',
  status: 'active',
};

const tasks = [
  { id: 'task-1', title: 'Design homepage', status: 'done', priority: 'high', version: 2 },
  { id: 'task-2', title: 'Write copy', status: 'todo', priority: 'medium', version: 1 },
];

const health = {
  total_tasks: 5,
  done_tasks: 2,
  overdue_tasks: 1,
  completion_rate: 0.4,
  overdue_rate: 0.2,
  health: 'at_risk',
};
const workload = { by_assignee: { 'alice@example.com': { total: 3, done: 1, in_progress: 1, overdue: 1 } } };
const cycleTime = { count: 2, average_days: 3.5, median_days: 3 };
const delivery = {
  total: 5,
  completed: 2,
  on_time: 1,
  late: 1,
  on_time_rate: 0.5,
  throughput: { last_7_days: 1, last_28_days: 2 },
  average_days: 3.5,
  median_days: 3,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

type SocketHandler = (...args: never[]) => void;

function makeFakeSocket() {
  const handlers = new Map<string, SocketHandler>();
  return {
    handlers,
    on: jest.fn((event: string, handler: SocketHandler) => { handlers.set(event, handler); }),
    emit: jest.fn(),
    disconnect: jest.fn(),
    fire: (event: string, ...args: never[]) => { handlers.get(event)?.(...args); },
  };
}

describe('Project page — analytics section', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  function mockApiWithDeferredAnalytics() {
    const defs = {
      health: deferred<unknown>(),
      workload: deferred<unknown>(),
      cycleTime: deferred<unknown>(),
      delivery: deferred<unknown>(),
    };
    mockedApiFetch.mockImplementation((path: string) => {
      if (path === '/projects/proj-1') return Promise.resolve(project);
      if (path.startsWith('/projects/proj-1/tasks')) return Promise.resolve(tasks);
      if (path.includes('/analytics/project-health')) return defs.health.promise;
      if (path.includes('/analytics/workload')) return defs.workload.promise;
      if (path.includes('/analytics/cycle-time')) return defs.cycleTime.promise;
      if (path.includes('/analytics/delivery')) return defs.delivery.promise;
      return Promise.reject(new Error(`unexpected apiFetch path: ${path}`));
    });
    return defs;
  }

  it('renders a loading state while analytics are fetching, then the numbers', async () => {
    const defs = mockApiWithDeferredAnalytics();
    render(<ProjectDetailPage />);

    await screen.findByRole('heading', { name: 'Website Redesign' });
    expect(screen.getByText('Loading analytics…')).toBeInTheDocument();
    expect(screen.queryByText(/tasks done/)).not.toBeInTheDocument();

    defs.health.resolve(health);
    defs.workload.resolve(workload);
    defs.cycleTime.resolve(cycleTime);
    defs.delivery.resolve(delivery);
    await waitFor(() => expect(screen.getByText(/2 of 5 tasks done \(40% complete\) · 1 overdue/)).toBeInTheDocument());
    expect(screen.getByText(/On-time rate 50%/)).toBeInTheDocument();
    expect(screen.getByText(/Average 3.5 days · median 3 days · 2 completed tasks/)).toBeInTheDocument();
    expect(screen.queryByText('Loading analytics…')).not.toBeInTheDocument();
  });

  it('shows the friendly error state when the analytics call fails, and the rest of the page still works', async () => {
    const defs = mockApiWithDeferredAnalytics();
    render(<ProjectDetailPage />);

    await screen.findByRole('heading', { name: 'Website Redesign' });
    defs.health.reject(new ApiError(503, 'Analytics service unavailable'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Analytics is currently unavailable — please try again later. The rest of this page still works.',
      ),
    );
    // Tasks still render despite the analytics failure.
    expect(screen.getByText('Design homepage')).toBeInTheDocument();
    expect(screen.getByText('Write copy')).toBeInTheDocument();
  });
});

describe('Project page — live indicator', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockedApiFetch.mockImplementation((path: string) => {
      if (path === '/projects/proj-1') return Promise.resolve(project);
      if (path.startsWith('/projects/proj-1/tasks')) return Promise.resolve(tasks);
      if (path.includes('/analytics/project-health')) return Promise.resolve(health);
      if (path.includes('/analytics/workload')) return Promise.resolve(workload);
      if (path.includes('/analytics/cycle-time')) return Promise.resolve(cycleTime);
      if (path.includes('/analytics/delivery')) return Promise.resolve(delivery);
      return Promise.reject(new Error(`unexpected apiFetch path: ${path}`));
    });
  });

  it('shows Connecting… at first, Live once the socket connects, and Offline on disconnect', async () => {
    localStorage.setItem('ws-access-token', 'test-token');
    const socket = makeFakeSocket();
    mockedIo.mockReturnValue(socket as never);
    render(<ProjectDetailPage />);

    await screen.findByRole('heading', { name: 'Website Redesign' });
    expect(screen.getByText('Connecting…')).toBeInTheDocument();

    act(() => { socket.fire('connect'); });
    await waitFor(() => expect(screen.getByText('Live')).toBeInTheDocument());
    expect(mockedIo).toHaveBeenCalledWith('http://localhost:4000', { auth: { token: 'test-token' } });

    act(() => { socket.fire('disconnect'); });
    await waitFor(() => expect(screen.getByText('Offline')).toBeInTheDocument());
  });

  it('shows Offline when there is no access token', async () => {
    render(<ProjectDetailPage />);
    await screen.findByRole('heading', { name: 'Website Redesign' });
    await waitFor(() => expect(screen.getByText('Offline')).toBeInTheDocument());
    expect(mockedIo).not.toHaveBeenCalled();
  });
});

describe('Project page — task edit', () => {
  const detailTask = { id: 'task-1', title: 'Design homepage', status: 'done', priority: 'high', version: 2, subtasks: [] };

  function mockApiForEdit(patchImpl: (path: string, options?: RequestInit) => Promise<unknown>) {
    mockedApiFetch.mockImplementation((path: string, options?: RequestInit) => {
      if (path === '/projects/proj-1') return Promise.resolve(project);
      if (path.startsWith('/projects/proj-1/tasks')) return Promise.resolve(tasks);
      if (path.includes('/analytics/project-health')) return Promise.resolve(health);
      if (path.includes('/analytics/workload')) return Promise.resolve(workload);
      if (path.includes('/analytics/cycle-time')) return Promise.resolve(cycleTime);
      if (path.includes('/analytics/delivery')) return Promise.resolve(delivery);
      if (path === '/tasks/task-1' && !options) return Promise.resolve(detailTask);
      if (path === '/tasks/task-1/attachments') return Promise.resolve([]);
      if (path === '/tasks/task-1' && options?.method === 'PATCH') return patchImpl(path, options);
      return Promise.reject(new Error(`unexpected apiFetch path: ${path}`));
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  async function openEditForm(user: ReturnType<typeof userEvent.setup>) {
    mockApiForEdit(async (_path, options) => {
      const body = JSON.parse(String(options?.body ?? '{}'));
      return { ...detailTask, title: body.title, status: body.status, version: detailTask.version + 1 };
    });
    render(<ProjectDetailPage />);
    await screen.findByText('Design homepage');
    await user.click(screen.getAllByRole('button', { name: 'Details & attachments' })[0]);
    await screen.findByRole('heading', { name: 'Task: Design homepage' });
  }

  it('saves title and status changes with the task version, and shows the updated task', async () => {
    const user = userEvent.setup();
    await openEditForm(user);

    const titleInput = screen.getByLabelText('Edit task title');
    expect(titleInput).toHaveValue('Design homepage');
    await user.clear(titleInput);
    await user.type(titleInput, 'Design homepage v2');
    await user.selectOptions(screen.getByLabelText('Edit task status'), 'in_progress');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(mockedApiFetch).toHaveBeenCalledWith(
      '/tasks/task-1',
      { method: 'PATCH', body: JSON.stringify({ title: 'Design homepage v2', status: 'in_progress', version: 2 }) },
    ));
    await waitFor(() => expect(screen.getByText('Task updated.')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Task: Design homepage v2' })).toBeInTheDocument();
    expect(screen.getByText('Design homepage v2')).toBeInTheDocument();
  });

  it('shows the stale-version message when the save is rejected with 409, and does not apply the edit', async () => {
    const user = userEvent.setup();
    mockApiForEdit(async () => { throw new ApiError(409, 'Stale task version'); });
    render(<ProjectDetailPage />);
    await screen.findByText('Design homepage');
    await user.click(screen.getAllByRole('button', { name: 'Details & attachments' })[0]);
    await screen.findByRole('heading', { name: 'Task: Design homepage' });

    await user.clear(screen.getByLabelText('Edit task title'));
    await user.type(screen.getByLabelText('Edit task title'), 'Overwritten title');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.getByText('This task was changed by someone else — reload the page and try again.')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Task: Design homepage' })).toBeInTheDocument();
    expect(screen.queryByText('Overwritten title')).not.toBeInTheDocument();
  });
});

describe('Project page — task delete', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockedApiFetch.mockImplementation((path: string, options?: RequestInit) => {
      if (path === '/projects/proj-1') return Promise.resolve(project);
      if (path.startsWith('/projects/proj-1/tasks')) return Promise.resolve(tasks);
      if (path.includes('/analytics/project-health')) return Promise.resolve(health);
      if (path.includes('/analytics/workload')) return Promise.resolve(workload);
      if (path.includes('/analytics/cycle-time')) return Promise.resolve(cycleTime);
      if (path.includes('/analytics/delivery')) return Promise.resolve(delivery);
      if (path === '/tasks/task-1' && options?.method === 'DELETE') return Promise.resolve({ deleted: true });
      return Promise.reject(new Error(`unexpected apiFetch path: ${path}`));
    });
  });

  it('asks for confirmation, deletes the task via the API and removes it from the list', async () => {
    const user = userEvent.setup();
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ProjectDetailPage />);
    await screen.findByText('Design homepage');

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
    await user.click(deleteButtons[0]);

    expect(confirmSpy).toHaveBeenCalledWith('Delete this task and its subtasks?');
    await waitFor(() => expect(mockedApiFetch).toHaveBeenCalledWith('/tasks/task-1', { method: 'DELETE' }));
    await waitFor(() => expect(screen.queryByText('Design homepage')).not.toBeInTheDocument());
    expect(screen.getByText('Write copy')).toBeInTheDocument();
    confirmSpy.mockRestore();
  });
});
