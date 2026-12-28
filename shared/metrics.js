export const addDays = (date, n) => new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10)
// Index each immutable roster once. This also keeps large attendance lists linear.
const peopleIndex=new WeakMap()
export function person(d,id){
 let map=peopleIndex.get(d.employees)
 if(!map){map=new Map(d.employees.map(x=>[x.id,x]));peopleIndex.set(d.employees,map)}
 return map.get(id)||{}
}
// A state refresh replaces the array. Build one period index per immutable snapshot.
const reviewIndex = new WeakMap()
export function summary(d, id, period) {
  let groups = reviewIndex.get(d.reviews)
  if (!groups) {
    groups = new Map()
    for (const review of d.reviews) {
      const key = JSON.stringify([review.employeeId, review.period])
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(review)
    }
    reviewIndex.set(d.reviews, groups)
  }
  const rs = groups.get(JSON.stringify([id, period])) || []
  const weight = rs.reduce((a, r) => a + Number(r.weight), 0)
  const scored = rs.every((r) => r.score != null && r.score !== '')
  return Math.abs(weight - 100) > 1e-6
    ? '权重 ' + Math.round(weight * 100) / 100 + '%'
    : scored
      ? rs.reduce((a, r) => a + (r.score * r.weight) / 100, 0).toFixed(1) + ' 分'
      : '待评分'
}
