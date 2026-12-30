import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import {
  Button,
  IconButton,
  Badge,
  Chip,
  Input,
  TextField,
  Alert,
  Spinner,
  ProgressBar,
  Divider,
  ToggleGroup,
  ToggleGroupItem,
} from '../index';

describe('Core UI Primitives', () => {
  describe('Button', () => {
    it('defaults to type="button", fires onClick, respects disabled, forwards ref, and uses bg-accent for primary', async () => {
      const user = userEvent.setup();
      const onClick = vi.fn();
      const ref = createRef<HTMLButtonElement>();

      const { rerender } = render(
        <Button ref={ref} variant="primary" onClick={onClick}>
          Save
        </Button>
      );

      const btn = screen.getByRole('button', { name: 'Save' });
      expect(btn).toHaveAttribute('type', 'button');
      expect(btn.className).toContain('bg-accent');
      expect(ref.current).toBe(btn);

      await user.click(btn);
      expect(onClick).toHaveBeenCalledTimes(1);

      rerender(
        <Button ref={ref} variant="primary" disabled onClick={onClick}>
          Save
        </Button>
      );
      await user.click(btn);
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(btn).toBeDisabled();
    });
  });

  describe('IconButton', () => {
    it('preserves aria-label and sets data-active="true" when active', () => {
      render(
        <IconButton aria-label="Toggle shuffle" active>
          <span>S</span>
        </IconButton>
      );

      const btn = screen.getByRole('button', { name: 'Toggle shuffle' });
      expect(btn).toHaveAttribute('type', 'button');
      expect(btn).toHaveAttribute('data-active', 'true');
    });
  });

  describe('Badge', () => {
    it('hides pill when invisible or count is 0 (unless dot), renders count otherwise', () => {
      const { rerender } = render(
        <Badge count={0}>
          <span>Inbox</span>
        </Badge>
      );
      expect(screen.queryByText('0')).not.toBeInTheDocument();

      rerender(
        <Badge count={5}>
          <span>Inbox</span>
        </Badge>
      );
      expect(screen.getByText('5')).toBeInTheDocument();

      rerender(
        <Badge count={5} invisible>
          <span>Inbox</span>
        </Badge>
      );
      expect(screen.queryByText('5')).not.toBeInTheDocument();

      rerender(
        <Badge count={0} dot>
          <span>Inbox</span>
        </Badge>
      );
      expect(screen.getByText('Inbox')).toBeInTheDocument();
      expect(document.querySelector('[data-badge-dot="true"]')).toBeInTheDocument();
    });
  });

  describe('Chip', () => {
    it('renders label and fires onDelete when Remove button is clicked', async () => {
      const user = userEvent.setup();
      const onDelete = vi.fn();

      render(<Chip label="Rock" onDelete={onDelete} />);
      expect(screen.getByText('Rock')).toBeInTheDocument();

      const removeBtn = screen.getByRole('button', { name: 'Remove' });
      await user.click(removeBtn);
      expect(onDelete).toHaveBeenCalledTimes(1);
    });
  });

  describe('Input & TextField', () => {
    it('Input renders adornments, forwards ref, and places focus glow on outer container only', () => {
      const ref = createRef<HTMLInputElement>();
      render(
        <Input
          ref={ref}
          placeholder="Search"
          inputClassName="text-[13px]"
          startAdornment={<span>*</span>}
          endAdornment={<span>x</span>}
        />
      );
      const input = screen.getByPlaceholderText('Search');
      const wrapper = input.parentElement;
      expect(ref.current).toBe(input);
      expect(input.className).toContain('prism-input-bare');
      expect(input.className).toContain('text-[13px]');
      expect(wrapper?.className).toContain('focus-within:border-accent');
      expect(screen.getByText('*')).toBeInTheDocument();
      expect(screen.getByText('x')).toBeInTheDocument();
    });

    it('TextField renders label, helperText, and sets aria-invalid="true" when error is true', () => {
      render(
        <TextField
          label="Playlist name"
          helperText="Name is required"
          error
        />
      );

      const input = screen.getByLabelText('Playlist name');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Name is required')).toBeInTheDocument();
    });
  });

  describe('Feedback', () => {
    it('Alert renders with role="alert"', () => {
      render(<Alert severity="error">Something went wrong</Alert>);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Something went wrong');
    });

    it('Spinner, ProgressBar, and Divider render with proper roles', () => {
      render(
        <div>
          <Spinner />
          <ProgressBar value={42} />
          <Divider />
        </div>
      );
      expect(screen.getByRole('status')).toBeInTheDocument();
      const progress = screen.getByRole('progressbar');
      expect(progress).toHaveAttribute('aria-valuenow', '42');
      expect(screen.getByRole('separator')).toBeInTheDocument();
    });
  });

  describe('ToggleGroup', () => {
    it('switches active item via click and ArrowRight, and does NOT deselect when clicking active item in exclusive mode', async () => {
      const user = userEvent.setup();
      const onValueChange = vi.fn();

      render(
        <ToggleGroup
          value="list"
          onValueChange={onValueChange}
          aria-label="View mode"
        >
          <ToggleGroupItem value="list">List</ToggleGroupItem>
          <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
        </ToggleGroup>
      );

      const listBtn = screen.getByRole('button', { name: 'List' });
      const gridBtn = screen.getByRole('button', { name: 'Grid' });

      expect(listBtn).toHaveAttribute('aria-pressed', 'true');
      expect(gridBtn).toHaveAttribute('aria-pressed', 'false');

      // Clicking already-active item in exclusive mode must NOT deselect
      await user.click(listBtn);
      expect(onValueChange).not.toHaveBeenCalled();

      // Clicking inactive item switches to it
      await user.click(gridBtn);
      expect(onValueChange).toHaveBeenCalledWith('grid');

      // Keyboard ArrowRight moves focus to Grid from List
      listBtn.focus();
      await user.keyboard('{ArrowRight}');
      expect(gridBtn).toHaveFocus();
    });

    it('applies size classes to ToggleGroupItem and includes base border class', () => {
      render(
        <ToggleGroup
          value="a"
          onValueChange={() => {}}
          size="xs"
          aria-label="Density"
        >
          <ToggleGroupItem value="a">A</ToggleGroupItem>
        </ToggleGroup>
      );

      const item = screen.getByRole('button', { name: 'A' });
      expect(item.className).toContain('px-2');
      expect(item.className).toContain('py-0.5');
      expect(item.className).toContain('text-[11px]');
      expect(item.className).toContain('border-transparent');
    });
  });
});
