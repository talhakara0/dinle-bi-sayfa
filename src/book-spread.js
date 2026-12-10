export function openSpread(page, total, singlePage = false) {
  const first = singlePage ? page : page - ((page - 1) % 2);
  const last = singlePage ? page : Math.min(first + 1, total);
  const facing = first === last ? null : page === first ? last : first;
  return {
    first, last, facing,
    previous: first > 1 ? Math.max(1, first - (singlePage ? 1 : 2)) : null,
    next: last < total ? last + 1 : null,
  };
}
