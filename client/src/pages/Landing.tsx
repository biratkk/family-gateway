import { Link } from 'react-router-dom';
import { Button } from '../components/ui/button.tsx';
import { useSession } from '../lib/session.tsx';
import { useTheme } from '../lib/theme.tsx';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import '../styles/landing.css';

const CREATE_FAMILY_PATH = '/app?focus=create-family';
const JOIN_FAMILY_PATH = '/app?focus=join-family';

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

function signInPath(destination: string): string {
  return `/signin?returnTo=${encodeURIComponent(destination)}`;
}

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

export function LandingPage() {
  useDocumentTitle('Manage AI access for your family');
  const { session } = useSession();
  const authenticated = Boolean(session?.authenticated);
  const createFamilyHref = authenticated ? CREATE_FAMILY_PATH : signInPath(CREATE_FAMILY_PATH);
  const joinFamilyHref = authenticated ? JOIN_FAMILY_PATH : signInPath(JOIN_FAMILY_PATH);

  return (
    <div className="landing-page">
      <section className="hero" aria-labelledby="hero-title">
        <div className="container">
          <div className="landing-hero">
            <div className="landing-hero__copy">
              <p className="hero-eyebrow">Private AI usage for groups</p>
              <h1 className="hero-title" id="hero-title">
                Manage AI access for your family
              </h1>
              <p className="hero-lede">
                Create a private group, connect your AI providers, and see the OpenRouter spend and limits that OpenRouter
                reports.
              </p>
              <p className="hero-availability">
                Private groups and OpenRouter usage today; sharing unused AI usage is planned.
              </p>
              <div className="hero-actions">
                <Button asChild size="lg">
                  <Link to={createFamilyHref}>Create a family</Link>
                </Button>
                <Button asChild variant="secondary" size="lg">
                  <Link to={joinFamilyHref} aria-describedby="join-family-cue">
                    Join a family
                  </Link>
                </Button>
              </div>
              <p className="hero-invite-cue" id="join-family-cue">
                Joining a family needs an invitation link from a group owner.
              </p>
              <HeroProviderLogos />
            </div>
            <HeroIllustration />
          </div>
        </div>
      </section>
    </div>
  );
}
