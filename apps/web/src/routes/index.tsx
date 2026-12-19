import { createFileRoute } from '@tanstack/react-router';
import { MarketView } from '@/features/market/MarketView';

export const Route = createFileRoute('/')({
  component: MarketView,
});
