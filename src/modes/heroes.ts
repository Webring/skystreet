// Герои (режимы): имена-отсылки без прямых названий произведений и персонажей.
// Внутренние id (odm, spider, flight, bat) не меняются — по ним живут настройки и код.
export type HeroId = 'odm' | 'spider' | 'flight' | 'bat';

export const HEROES: Record<HeroId, { name: string; tagline: string; icon: string }> = {
	odm: { name: 'Разведчик', tagline: 'Свобода за стеной', icon: 'swords' },
	spider: { name: 'Стенолаз', tagline: 'Дружелюбный сосед', icon: 'hub' },
	flight: { name: 'Алый плащ', tagline: 'Это птица? Это самолёт?', icon: 'rocket_launch' },
	bat: { name: 'Ночной страж', tagline: 'Сигнал на облаках', icon: 'paragliding' },
};
