import { render, screen } from '@testing-library/react';
import TaskCard from '../components/TaskCard';
import type { Task } from '../lib/api';

const task: Task = {
  id: 'task-1',
  title: 'Write the onboarding guide',
  description: 'Cover setup and first project',
  status: 'in_progress',
  priority: 'high',
  version: 3,
  dueDate: '2026-12-20',
};

describe('TaskCard', () => {
  it('renders the title, status, priority and version', () => {
    render(<TaskCard task={task} />);
    expect(screen.getByRole('heading', { name: 'Write the onboarding guide' })).toBeInTheDocument();
    expect(screen.getByText('in progress')).toBeInTheDocument();
    expect(screen.getByText(/Priority: high/)).toBeInTheDocument();
    expect(screen.getByText(/Version: 3/)).toBeInTheDocument();
  });

  it('renders the description and due date when present', () => {
    render(<TaskCard task={task} />);
    expect(screen.getByText('Cover setup and first project')).toBeInTheDocument();
    expect(screen.getByText(/Due: 2026-12-20/)).toBeInTheDocument();
  });

  it('renders without description or due date', () => {
    render(<TaskCard task={{ ...task, description: undefined, dueDate: null }} />);
    expect(screen.getByRole('heading', { name: 'Write the onboarding guide' })).toBeInTheDocument();
    expect(screen.queryByText(/Due:/)).not.toBeInTheDocument();
  });
});
