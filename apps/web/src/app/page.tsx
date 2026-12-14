import { site } from '@/lib/site';

// Placeholder until the deal flow lands in phase 4.
export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-3 px-6 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">{site.name}</h1>
      <p className="text-neutral-600">{site.description}</p>
    </main>
  );
}
