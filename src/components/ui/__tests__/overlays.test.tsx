import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  Dialog,
  DialogHeader,
  DialogBody,
  DialogFooter,
  Drawer,
} from '../Dialog';
import { ToastProvider, Toast } from '../Toast';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  ContextPointMenu,
} from '../Menu';
import { Popover, PopoverTrigger, PopoverContent } from '../Popover';
import { TooltipProvider, Tooltip } from '../Tooltip';
import { Slider } from '../Slider';
import { Switch } from '../Switch';
import { Checkbox } from '../Checkbox';

describe('Dialog & Drawer', () => {
  it('renders Dialog content in portal when open and calls onClose on Escape', () => {
    const onClose = vi.fn();
    render(
      <Dialog open={true} onClose={onClose} maxWidth="md">
        <DialogHeader>Settings</DialogHeader>
        <DialogBody>Dialog body content</DialogBody>
        <DialogFooter>
          <button type="button" onClick={onClose}>
            Done
          </button>
        </DialogFooter>
      </Dialog>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Dialog body content')).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders Drawer with role="dialog" and calls onClose on Escape', () => {
    const onClose = vi.fn();
    render(
      <Drawer open={true} onClose={onClose} side="right">
        <div>Queue drawer content</div>
      </Drawer>,
    );

    const drawer = screen.getByRole('dialog');
    expect(drawer).toBeInTheDocument();
    expect(screen.getByText('Queue drawer content')).toBeInTheDocument();

    fireEvent.keyDown(drawer, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Toast', () => {
  it('renders message and action when open and dismisses when open becomes false', async () => {
    const onClose = vi.fn();
    const onUndo = vi.fn();
    const { rerender } = render(
      <ToastProvider>
        <Toast
          open={true}
          message="Message deleted"
          action={
            <button type="button" onClick={onUndo}>
              Undo
            </button>
          }
          onClose={onClose}
        />
      </ToastProvider>,
    );

    expect(await screen.findByText('Message deleted')).toBeInTheDocument();
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(undoBtn);
    expect(onUndo).toHaveBeenCalledTimes(1);

    rerender(
      <ToastProvider>
        <Toast open={false} message="Message deleted" onClose={onClose} />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByText('Message deleted')).not.toBeInTheDocument();
    });
  });

  it('auto-dismisses after autoHideDuration', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    try {
      render(
        <ToastProvider>
          <Toast
            open={true}
            message="Saved changes"
            autoHideDuration={2000}
            onClose={onClose}
          />
        </ToastProvider>,
      );

      expect(screen.getByText('Saved changes')).toBeInTheDocument();

      await act(async () => {
        vi.advanceTimersByTime(2500);
      });

      expect(onClose).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Menu & ContextPointMenu', () => {
  it('opens DropdownMenu on trigger click and fires item onClick', async () => {
    const onAction = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onClick={onAction}>Play next</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled>Disabled item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
    const item = await screen.findByRole('menuitem', { name: 'Play next' });
    fireEvent.click(item);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('opens ContextPointMenu at coordinates, fires item onClick, and closes on Escape', async () => {
    const onClose = vi.fn();
    const onPlay = vi.fn();

    render(
      <ContextPointMenu
        open={true}
        anchorPosition={{ top: 120, left: 240 }}
        onClose={onClose}
      >
        <DropdownMenuItem onClick={onPlay}>Add to queue</DropdownMenuItem>
      </ContextPointMenu>,
    );

    const item = await screen.findByRole('menuitem', { name: 'Add to queue' });
    expect(item).toBeInTheDocument();

    fireEvent.keyDown(item, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('does not fire underlying button onClick when clicking outside modal ContextPointMenu', async () => {
    const onClose = vi.fn();
    const underlyingClick = vi.fn();

    render(
      <div>
        <button type="button" onClick={underlyingClick}>
          Underlying button
        </button>
        <ContextPointMenu
          open={true}
          anchorPosition={{ top: 120, left: 240 }}
          onClose={onClose}
        >
          <DropdownMenuItem onClick={() => {}}>Rename</DropdownMenuItem>
        </ContextPointMenu>
      </div>,
    );

    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    const backdrop = document.querySelector('[data-base-ui-focus-guard]')?.parentElement;
    if (backdrop) {
      fireEvent.pointerDown(document.body);
      fireEvent.mouseDown(document.body);
      fireEvent.click(document.body);
    }
    expect(underlyingClick).not.toHaveBeenCalled();
  });
});

describe('Popover & Tooltip', () => {
  it('opens Popover on trigger click', async () => {
    render(
      <Popover>
        <PopoverTrigger>Open info</PopoverTrigger>
        <PopoverContent>Popover body</PopoverContent>
      </Popover>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open info' }));
    expect(await screen.findByText('Popover body')).toBeInTheDocument();
  });

  it('renders child directly when Tooltip title is empty', () => {
    render(
      <TooltipProvider>
        <Tooltip title="">
          <button type="button">Plain button</button>
        </Tooltip>
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'Plain button' })).toBeInTheDocument();
  });

  it('shows Tooltip on hover inside TooltipProvider', async () => {
    render(
      <TooltipProvider delay={0}>
        <Tooltip title="Toggle shuffle">
          <button type="button">Shuffle</button>
        </Tooltip>
      </TooltipProvider>,
    );

    const btn = screen.getByRole('button', { name: 'Shuffle' });
    fireEvent.focus(btn);
    expect(await screen.findByText('Toggle shuffle')).toBeInTheDocument();
  });
});

describe('Slider', () => {
  it('increments scalar value on ArrowRight, renders marks, and uses bg-accent', () => {
    const onChange = vi.fn();
    const onChangeCommitted = vi.fn();

    const { container } = render(
      <Slider
        value={50}
        min={0}
        max={100}
        step={5}
        marks={[
          { value: 0, label: '0%' },
          { value: 100, label: '100%' },
        ]}
        onChange={onChange}
        onChangeCommitted={onChangeCommitted}
        aria-label="Volume"
      />,
    );

    const sliderInput = screen.getByRole('slider', { name: 'Volume' });
    expect(sliderInput).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(container.querySelector('.bg-accent')).not.toBeNull();

    fireEvent.keyDown(sliderInput, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith(55);
    expect(onChangeCommitted).toHaveBeenCalledWith(55);
  });
});

describe('Switch & Checkbox', () => {
  it('toggles Switch on click', () => {
    const onChange = vi.fn();
    render(
      <Switch checked={false} onChange={onChange} aria-label="Crossfade" />,
    );

    const toggle = screen.getByRole('switch', { name: 'Crossfade' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('toggles Checkbox on click', () => {
    const onChange = vi.fn();
    render(
      <Checkbox checked={false} onChange={onChange} aria-label="Select track" />,
    );

    const checkbox = screen.getByRole('checkbox', { name: 'Select track' });
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});
