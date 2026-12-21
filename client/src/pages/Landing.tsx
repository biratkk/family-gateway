import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  LockKeyhole,
  ShieldCheck,
  Unplug,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import { useTheme } from '../lib/theme.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import { WARN_BADGE_CLASS } from '../lib/ui.ts';
import '../styles/landing.css';

const HERO_PROVIDERS = [
  {
    name: 'Anthropic',
    lightSrc: '/brand/providers/anthropic-symbol-slate.svg',
    darkSrc: '/brand/providers/anthropic-symbol-ivory.svg',
    logoClass: 'hero-provider__logo--anthropic',
  },
  {
    name: 'OpenAI',
    lightSrc: '/brand/providers/openai-blossom-black.svg',
    darkSrc: '/brand/providers/openai-blossom-white.svg',
    logoClass: 'hero-provider__logo--openai',
  },
];

const PROVIDER_DOCS = [
  {
    name: 'Anthropic',
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
  },
  {
    name: 'OpenAI',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    name: 'OpenRouter',
    docsUrl: 'https://openrouter.ai/docs/api-reference/overview',
  },
];

interface FeatureIllustration {
  src: string;
  width: number;
  height: number;
}

const AVAILABLE_FEATURES: Array<{ title: string; body: string; illustration: FeatureIllustration }> = [
  {
    title: 'Start a private group',
    body: 'Create a private group and invite people by email. Only current members can see group content. Owners manage invitations, revoke unused links, and remove members.',
    illustration: { src: '/illustrations/undraw/invite-only_373f.svg', width: 799, height: 775 },
  },
  {
    title: 'Connect your AI providers',
    body: 'Add Anthropic, OpenAI, or OpenRouter API keys. Keys are encrypted at rest, and you can disconnect a key at any time. The full key is never returned to the browser, logged, or shown to other members. Only a short hint and label are visible.',
    illustration: { src: '/illustrations/undraw/plug-in_hy0z.svg', width: 960, height: 644 },
  },
  {
    title: 'See your OpenRouter usage',
    body: 'See the spend and limits that OpenRouter reports. Missing spend stays unknown, and usage records store amounts, not prompts or replies.',
    illustration: { src: '/illustrations/undraw/analytics_6mru.svg', width: 762, height: 690 },
  },
];

const PLANNED_FLOW_STEPS: Array<{ icon: LucideIcon; title: string; body: string }> = [
  {
    icon: ShieldCheck,
    title: 'Check sharing readiness',
    body: 'See what each provider needs before any request is recorded.',
  },
  {
    icon: UserCheck,
    title: 'Recipient decides',
    body: 'When sharing is on, only the recipient can approve or decline. They also see how much they keep.',
  },
  {
    icon: LockKeyhole,
    title: 'Reserve once, atomically',
    body: 'Once a provider-supported sharing mechanism is verified, approval reserves the share once. A retry cannot apply it twice.',
  },
  {
    icon: Unplug,
    title: 'Stop when access changes',
    body: 'When calls are routed, leaving the group or disconnecting the provider stops new calls against the share.',
  },
];


function HeroProviderLogos() {
  const { resolvedTheme } = useTheme();

  return (
    <ul className="hero-providers" aria-label="Providers shown">
      {HERO_PROVIDERS.map((provider) => (
        <li key={provider.name}>
          <span className="hero-provider">
            <img
              className={`hero-provider__logo ${provider.logoClass}`}
              src={resolvedTheme === 'dark' ? provider.darkSrc : provider.lightSrc}
              alt={provider.name}
              width={provider.name === 'OpenAI' ? 64 : 46}
              height={provider.name === 'OpenAI' ? 64 : 32}
              decoding="async"
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

function HeroIllustration() {
  return (
    <figure className="hero-illustration">
      <img
        data-illustration="hero-sol"
        src="/illustrations/family-gateway-hero.svg"
        alt="Three people gather around a closed emerald gate with a small chip emblem."
        width={640}
        height={500}
        decoding="async"
        fetchPriority="high"
      />
    </figure>
  );
}

function FeatureCarousel() {
  const total = AVAILABLE_FEATURES.length;
  const trackRef = useRef<HTMLUListElement | null>(null);
  const activeIndexRef = useRef(0);
  const [activeIndex, setActiveIndex] = useState(0);

  const updateActiveIndex = (index: number) => {
    activeIndexRef.current = index;
    setActiveIndex(index);
  };

  const goTo = (index: number) => {
    const target = ((index % total) + total) % total;
    updateActiveIndex(target);
    const track = trackRef.current;
    const slide = track?.children[target] as HTMLElement | undefined;
    if (!track || !slide) return;
    track.scrollTo({ left: slide.offsetLeft - track.offsetLeft, behavior: 'auto' });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const target = event.target as HTMLElement;
    if (target.matches('input, textarea, select')) return;
    event.preventDefault();
    goTo(activeIndexRef.current + (event.key === 'ArrowRight' ? 1 : -1));
  };

  const handleScroll = () => {
    const track = trackRef.current;
    if (!track) return;
    const trackLeft = track.getBoundingClientRect().left;
    let closest = 0;
    let closestDistance = Number.POSITIVE_INFINITY;
    Array.from(track.children).forEach((child, index) => {
      const distance = Math.abs((child as HTMLElement).getBoundingClientRect().left - trackLeft);
      if (distance < closestDistance) {
        closest = index;
        closestDistance = distance;
      }
    });
    if (closest !== activeIndexRef.current) updateActiveIndex(closest);
  };

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const syncToResize = () => {
      const slide = track.children[activeIndexRef.current] as HTMLElement | undefined;
      if (slide) track.scrollTo({ left: slide.offsetLeft - track.offsetLeft, behavior: 'auto' });
    };
    const observer = new ResizeObserver(syncToResize);
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className="feature-carousel"
      role="region"
      aria-roledescription="carousel"
      aria-label="Available features"
      aria-describedby="feature-carousel-help"
      onKeyDown={handleKeyDown}
    >
      <p className="sr-only" id="feature-carousel-help">
        Use the previous and next buttons or the left and right arrow keys to move through available features.
      </p>
      <ul
        className="today-features"
        id="available-features-track"
        aria-label="Available features"
        tabIndex={0}
        ref={trackRef}
        onScroll={handleScroll}
      >
        {AVAILABLE_FEATURES.map((feature, index) => (
          <li
            className="today-feature"
            key={feature.title}
            role="group"
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${total}: ${feature.title}`}
            aria-hidden={index === activeIndex ? undefined : true}
          >
            <div className="today-feature__head">
              <span className="today-feature__icon today-feature__icon--available" aria-hidden="true">
                <Check size={18} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <h3 className="today-feature__title">{feature.title}</h3>
            </div>
            <div className="today-feature__main">
              <p className="today-feature__body">{feature.body}</p>
              <figure className="today-feature__art">
                <img
                  data-illustration="feature-undraw"
                  src={feature.illustration.src}
                  alt=""
                  aria-hidden="true"
                  width={feature.illustration.width}
                  height={feature.illustration.height}
                  decoding="async"
                />
              </figure>
            </div>
          </li>
        ))}
      </ul>
      <div className="feature-carousel__controls">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="feature-carousel__control"
          aria-label="Previous feature"
          title="Previous feature"
          aria-controls="available-features-track"
          onClick={() => goTo(activeIndexRef.current - 1)}
        >
          <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <p className="feature-carousel__status" aria-live="polite" aria-atomic="true">
          Feature {activeIndex + 1} of {total}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="feature-carousel__control"
          aria-label="Next feature"
          title="Next feature"
          aria-controls="available-features-track"
          onClick={() => goTo(activeIndexRef.current + 1)}
        >
          <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

export function LandingPage() {
  useDocumentTitle('Manage AI access for your family');
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);

  return (
    <div className="landing-page">
      <section className="hero">
        <div className="container">
          <div className="landing-hero">
            <div className="landing-hero__copy">
              <p className="hero-eyebrow">Private AI usage for groups</p>
              <h1 className="hero-title">Manage AI access for your family</h1>
              <p className="hero-lede">
                Create a private group, connect your AI providers, and see the OpenRouter spend and limits that OpenRouter
                reports.
              </p>
              <p className="hero-availability">
                Private groups and OpenRouter usage today; allowance sharing is planned.
              </p>
              <div className="hero-actions">
                {authenticated ? (
                  <Button asChild size="lg">
                    <Link to="/app">Open dashboard</Link>
                  </Button>
                ) : (
                  <Button asChild size="lg">
                    <Link to="/signin">Sign in to start a group</Link>
                  </Button>
                )}
                <Button asChild variant="secondary" size="lg">
                  <a href="#what-works-today">
                    See what we offer
                    <ArrowDown size={16} strokeWidth={1.75} aria-hidden="true" />
                  </a>
                </Button>
              </div>
              <HeroProviderLogos />
            </div>
            <HeroIllustration />
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="how-it-works" aria-labelledby="how-planned how-title">
        <div className="container">
          <header className="landing-section__head landing-section__head--wide">
            <p className="flow-eyebrow">
              <Badge variant="outline" className={WARN_BADGE_CLASS}>
                Planned
              </Badge>
            </p>
            <span id="how-planned" className="sr-only">
              Planned:
            </span>
            <h2 className="doc-title landing-flow-title" id="how-title">
              How does this work?
            </h2>
            <p className="doc-lede">
              Sharing unused AI allowance (the AI usage available on a plan) is planned. You can set up your group now,
              but you cannot share allowance yet.
            </p>
          </header>
          <div className="stage stage--flow">
            <ol className="flow-diagram" data-illustration="planned-flow" aria-label="Planned sharing request flow">
              {PLANNED_FLOW_STEPS.map((step, index) => {
                const StepIcon = step.icon;
                return (
                  <li className="flow-step" key={step.title}>
                    <div className="flow-step__head">
                      <span className="flow-step__index" aria-hidden="true">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="flow-step__icon" aria-hidden="true">
                        <StepIcon size={18} strokeWidth={1.75} />
                      </span>
                    </div>
                    <h3 className="flow-step__title">{step.title}</h3>
                    <p className="flow-step__body">{step.body}</p>
                    {index < PLANNED_FLOW_STEPS.length - 1 ? (
                      <span className="flow-step__arrow" aria-hidden="true">
                        <ArrowRight size={18} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            <p className="flow-docs">
              <Button asChild variant="link" className="h-auto px-0">
                <Link to="/docs/sharing">Sharing availability and details in Docs</Link>
              </Button>
            </p>
          </div>
        </div>
      </section>

      <section className="doc-section landing-section" id="what-works-today" aria-labelledby="today-title">
        <div className="container">
          <header className="landing-section__head">
            <h2 className="doc-title" id="today-title">
              What we offer
            </h2>
            <p className="doc-lede">Private groups, connected provider keys, and OpenRouter usage are ready to use.</p>
            <ul className="provider-doc-links" aria-label="Provider documentation">
              {PROVIDER_DOCS.map((provider) => (
                <li key={provider.name}>
                  <a href={provider.docsUrl} target="_blank" rel="noreferrer">
                    <span>Read {provider.name} docs</span>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          </header>
          <div className="stage stage--today">
            <FeatureCarousel />
            <div className="today-docs">
              <p className="today-docs__availability">
                <Button asChild variant="link" className="h-auto px-0">
                  <Link to="/docs">Current availability and details in Docs</Link>
                </Button>
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
