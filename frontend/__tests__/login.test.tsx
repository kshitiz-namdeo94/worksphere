import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LoginPage from '../app/(auth)/login/page';

const mockPush = jest.fn();
const mockLogin = jest.fn();
const mockRegister = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('../lib/auth', () => ({
  useAuth: () => ({ login: mockLogin, register: mockRegister }),
}));

describe('Login page', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  async function fillAndSubmit(email: string, password: string) {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), email);
    await user.type(screen.getByLabelText('Password'), password);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    return user;
  }

  it('renders email and password fields and a submit button', () => {
    render(<LoginPage />);
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('does not submit when the email is invalid', async () => {
    render(<LoginPage />);
    await fillAndSubmit('not-an-email', 'valid-password-1');
    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  // jsdom does not enforce minLength (validity.tooShort is always false
  // there), so the submit-blocking itself is browser-native and cannot be
  // observed here. What can be asserted is that the constraint exists.
  it('requires a password of at least 8 characters', () => {
    render(<LoginPage />);
    expect(screen.getByLabelText('Password')).toHaveAttribute('minLength', '8');
  });

  it('submits the entered email and password and navigates on success', async () => {
    mockLogin.mockResolvedValue(undefined);
    render(<LoginPage />);
    await fillAndSubmit('user@example.com', 'valid-password-1');
    expect(mockLogin).toHaveBeenCalledWith('user@example.com', 'valid-password-1');
    expect(mockPush).toHaveBeenCalledWith('/dashboard');
  });

  it('shows the error returned by a failed login and does not navigate', async () => {
    mockLogin.mockRejectedValue(new Error('Invalid email or password'));
    render(<LoginPage />);
    await fillAndSubmit('user@example.com', 'valid-password-1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('switches to register mode and submits the full name, email and password', async () => {
    mockRegister.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<LoginPage />);
    await user.click(screen.getByRole('button', { name: 'No account? Create one' }));
    expect(screen.getByLabelText('Full name')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Full name'), 'Test User');
    await user.type(screen.getByLabelText('Email'), 'new@example.com');
    await user.type(screen.getByLabelText('Password'), 'valid-password-1');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(mockRegister).toHaveBeenCalledWith('new@example.com', 'valid-password-1', 'Test User');
    expect(mockPush).toHaveBeenCalledWith('/dashboard');
  });
});
