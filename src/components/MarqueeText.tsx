import React, { useRef, useState, useEffect } from 'react';

interface MarqueeTextProps {
  text: string;
  className?: string;
  style?: React.CSSProperties;
  speed?: number; // pixels per second (default 32)
  startDelay?: number; // seconds to pause at start (default 2.5)
  endDelay?: number; // seconds to pause at end (default 2.0)
}

export const MarqueeText: React.FC<MarqueeTextProps> = ({
  text,
  className = '',
  style,
  speed = 32,
  startDelay = 2.5,
  endDelay = 2.0,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const animationRef = useRef<Animation | null>(null);
  const [overflow, setOverflow] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    const measure = () => {
      if (!containerRef.current || !textRef.current) return;
      const containerWidth = containerRef.current.clientWidth;
      const textWidth = textRef.current.scrollWidth;
      const diff = textWidth - containerWidth;
      setOverflow(diff > 4 ? diff : 0);
    };

    measure();

    const resizeObserver = new ResizeObserver(() => {
      measure();
    });

    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }
    if (textRef.current) {
      resizeObserver.observe(textRef.current);
    }

    return () => resizeObserver.disconnect();
  }, [text]);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;

    if (overflow <= 0) {
      animationRef.current?.cancel();
      animationRef.current = null;
      el.style.transform = 'translateX(0px)';
      return;
    }

    if (isPaused) {
      animationRef.current?.pause();
      return;
    }

    if (animationRef.current && animationRef.current.playState === 'paused') {
      animationRef.current.play();
      return;
    }

    const scrollDuration = Math.max(1, overflow / speed);
    const returnDuration = Math.min(2, Math.max(0.8, overflow / (speed * 1.8)));
    const totalDuration = startDelay + scrollDuration + endDelay + returnDuration;

    const t1 = startDelay / totalDuration;
    const t2 = (startDelay + scrollDuration) / totalDuration;
    const t3 = (startDelay + scrollDuration + endDelay) / totalDuration;

    if (typeof el.animate !== 'function') return;

    const anim = el.animate(
      [
        { transform: 'translateX(0px)', offset: 0, easing: 'linear' },
        { transform: 'translateX(0px)', offset: t1, easing: 'ease-in-out' },
        { transform: `translateX(${-overflow}px)`, offset: t2, easing: 'linear' },
        { transform: `translateX(${-overflow}px)`, offset: t3, easing: 'ease-in-out' },
        { transform: 'translateX(0px)', offset: 1 },
      ],
      {
        duration: totalDuration * 1000,
        iterations: Infinity,
      },
    );
    animationRef.current = anim;

    return () => {
      anim.cancel();
      if (animationRef.current === anim) {
        animationRef.current = null;
      }
    };
  }, [overflow, speed, startDelay, endDelay, text, isPaused]);

  return (
    <div
      ref={containerRef}
      title={text}
      onMouseEnter={() => {
        if (overflow > 0) {
          setIsPaused(true);
        }
      }}
      onMouseLeave={() => {
        if (overflow > 0) {
          setIsPaused(false);
        }
      }}
      className="w-full min-w-0 overflow-hidden relative select-none"
      style={{
        maskImage:
          overflow > 0
            ? 'linear-gradient(to right, transparent 0, black 6px, black calc(100% - 6px), transparent 100%)'
            : undefined,
        WebkitMaskImage:
          overflow > 0
            ? 'linear-gradient(to right, transparent 0, black 6px, black calc(100% - 6px), transparent 100%)'
            : undefined,
      }}
    >
      <span
        ref={textRef}
        style={{
          display: 'inline-block',
          whiteSpace: 'nowrap',
          paddingLeft: overflow > 0 ? 4 : undefined,
          paddingRight: overflow > 0 ? 6 : undefined,
          ...style,
        }}
        className={className}
      >
        {text}
      </span>
    </div>
  );
};
