import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretDown, CheckCircle, MagnifyingGlass, MegaphoneSimple, X } from '@phosphor-icons/react';
import { REPORT_PROVIDERS, type ReportSelection } from '../../../shared/marketing-unified-report';
import { providerNames } from './CampaignMergeDialog';

type Props = {
  options: ReportSelection[];
  value: string;
  onChange: (id: string) => void;
  loading: boolean;
  disabled: boolean;
  optionLabel: (selection: ReportSelection) => string;
};

type Group = { id: string; title: string; items: ReportSelection[] };

export function MarketingReportCampaignPicker({ options, value, onChange, loading, disabled, optionLabel }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => options.find(option => option.id === value) ?? null, [options, value]);

  const groups = useMemo<Group[]>(() => {
    const term = search.trim().toLocaleLowerCase('ar');
    const filtered = !term
      ? options
      : options.filter(option => `${optionLabel(option)} ${option.name} ${option.detail}`.toLocaleLowerCase('ar').includes(term));
    return ['merged', ...REPORT_PROVIDERS, 'website']
      .map(provider => {
        const items = filtered.filter(option => provider === 'merged'
          ? option.kind === 'merged'
          : option.provider === provider);
        if (!items.length) return null;
        return {
          id: provider,
          title: provider === 'merged'
            ? 'الحملات المدمجة'
            : provider === 'website'
              ? 'الموقع الإلكتروني (Website)'
              : providerNames[provider as keyof typeof providerNames],
          items,
        } satisfies Group;
      })
      .filter((group): group is Group => !!group);
  }, [options, optionLabel, search]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
  }, [disabled]);

  const visibleCount = groups.reduce((sum, group) => sum + group.items.length, 0);
  const summary = selected ? optionLabel(selected) : loading ? 'جاري تحميل الحملات…' : 'اختر الحملة بالاسم';

  return <div className="mr-campaign-picker" ref={panelRef}>
    <label htmlFor="mr-campaign-picker-trigger"><span>الحملة الإعلانية</span></label>
    <button
      id="mr-campaign-picker-trigger"
      type="button"
      className="mr-campaign-picker-trigger"
      disabled={disabled}
      aria-expanded={open}
      aria-controls="mr-campaign-picker-popup"
      onClick={() => setOpen(value => !value)}
    >
      <span className="mr-campaign-picker-trigger-content">
        <strong dir="auto">{summary}</strong>
        <small>{selected ? selected.detail : `${options.length.toLocaleString('en-US')} حملة متاحة`}</small>
      </span>
      <CaretDown size={16} />
    </button>

    {selected && <div className="mr-campaign-current" aria-label="الحملة المختارة حالياً">
      <div className="mr-campaign-current-text">
        <span><MegaphoneSimple size={15} /> الحملة المختارة</span>
        <strong dir="auto">{optionLabel(selected)}</strong>
        <small>{selected.detail}</small>
      </div>
      <button type="button" className="mr-campaign-clear" onClick={() => onChange('')}>
        <X size={14} /> مسح الاختيار
      </button>
    </div>}

    {open && <div id="mr-campaign-picker-popup" className="mr-campaign-picker-popup" role="group" aria-label="اختيار الحملة الإعلانية">
      <div className="mr-campaign-picker-top">
        <label className="mr-campaign-search">
          <MagnifyingGlass size={17} />
          <input
            autoFocus
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="ابحث باسم الحملة"
            aria-label="ابحث باسم الحملة"
          />
        </label>
        <div className="mr-campaign-picker-stats">
          <strong>{visibleCount.toLocaleString('en-US')}</strong>
          <small>حملة مطابقة</small>
        </div>
      </div>

      <div className="mr-campaign-groups">
        {groups.length ? groups.map(group => <section key={group.id} className="mr-campaign-group">
          <header>
            <strong>{group.title}</strong>
            <small>{group.items.length.toLocaleString('en-US')} حملة</small>
          </header>
          <div className="mr-campaign-group-list">
            {group.items.map(option => {
              const active = option.id === value;
              return <button
                type="button"
                key={option.id}
                className={`mr-campaign-option${active ? ' active' : ''}`}
                onClick={() => {
                  onChange(option.id);
                  setOpen(false);
                  setSearch('');
                }}
              >
                <span className="mr-campaign-option-text">
                  <strong dir="auto">{optionLabel(option)}</strong>
                  <small>{option.detail}</small>
                </span>
                {active ? <span className="mr-campaign-option-check"><CheckCircle size={16} /> مختارة</span> : null}
              </button>;
            })}
          </div>
        </section>) : <p className="mr-campaign-empty">لا توجد حملات مطابقة للبحث الحالي.</p>}
      </div>

      <div className="mr-campaign-picker-bottom">
        <small>تم الاحتفاظ بنفس المنطق والبيانات، مع تحسين واجهة الاختيار فقط.</small>
        <button type="button" className="mr-primary" onClick={() => setOpen(false)}>إغلاق</button>
      </div>
    </div>}
  </div>;
}
