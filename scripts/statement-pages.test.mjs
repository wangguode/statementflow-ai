// Node 24+, local only. Resolve the same schema module as the Next app.
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
registerHooks({resolve(specifier, context, next) {
  return next(specifier === '@/lib/schema' ? new URL('../src/lib/schema.ts', import.meta.url).href : specifier, context);
}});
const {parseDocumentHeuristically:parse}=await import('../src/lib/heuristic-parser.ts');
const start='--- PDF page 1 ---\nOpening Balance 100.00\nDate Description Amount Balance\n2026-12-01 Deposit 45.00 145.00\n';
const page='Page 1 of 2\n--- PDF page 2 ---\nPage 2 of 2\nDate Description Amount Balance\n';
const end='\n2026-12-03 Card 5.00 129.75\nClosing Balance 129.75';
const read=body=>parse(start+body+end,'synthetic.pdf');
for(const gap of [' ', '\n', '\n'+page]) test('row across '+gap.length+' separator characters',()=>{
 const r=read('2026-12-02 Groceries'+gap+'10.25 134.75');
 assert.deepEqual(r.transactions.map(t=>[t.description,t.type,t.amount]),[['Deposit','credit',45],['Groceries','debit',10.25],['Card','debit',5]]);
 assert.equal(r.reconciliation.isBalanced,true);
});
for(const [name,row] of Object.entries({missing:'Groceries',typo:'Groceries 1O.25 134.75',wrongGrouping:'Groceries 1,0.25 134.75',extra:'Groceries 10.00 10.25 134.75',sign:'Groceries +10.25 134.75',wrongBalance:'Groceries 10.25 135.00',precision:'Groceries 10.254 134.75',badClosing:'Groceries 10.25 13O.75',missingColumn:'Groceries 134.75'})) test('block entire statement: '+name,()=>{
 const r=read(page+'2026-12-02 '+row);assert.equal(r.transactions.length,0);assert.match(r.meta.warnings[0],/Page 2, line 3/);
});
test('a broken transaction does not borrow the next dated row',()=>{
 const r=read('2026-12-02 Groceries\n'+page);assert.equal(r.transactions.length,0);assert.match(r.meta.warnings[0],/Page 1, line 4/);
});
test('zero and repeated payments preserved',()=>{
 const r=parse('Opening Balance 10.00\n2026-12-01 Card 0.00 10.00\n2026-12-01 Card 2.00 8.00\n2026-12-01 Card 2.00 6.00\nClosing Balance 6.00','card.pdf');
 assert.deepEqual(r.transactions.map(t=>t.amount),[0,2,2]);assert.equal(r.reconciliation.isBalanced,true);
});
test('summary and page rollover are not transactions',()=>{
 const r=read('Balance carried forward 145.00\n'+page+'Balance brought forward 145.00\n2026-12-02 Card (10.25) 134.75');
 assert.equal(r.transactions.length,3);assert.equal(r.reconciliation.isBalanced,true);
});
for (const row of ['2026-12-02', '2026-02-30 Card 5.00', '2026-12-02 Card', '2026-12-02 Card +4.00 DR', 'Opening Balance 1O0.00', 'Closing Balance 1,0.00', 'Balance carried forward 140.00', 'Balance brought forward 155.00']) test('locate '+row,()=>{
 const r=parse(`Opening Balance 100.00\n2026-12-01 Deposit +45.00\n${row}`,'text.txt');
 assert.equal(r.transactions.length,0);assert.equal(r.sourceLine,3);
});
test('signs take precedence over descriptions, including first row with balance',()=>{
 const r=parse('Account 12 Checking\n2026-12-01 Deposit -5.00 95.00\n2026-12-02 Card +2.00 97.00','test.pdf');
 assert.equal(r.reconciliation.openingBalance,100);assert.deepEqual(r.transactions.map(t=>t.type),['debit','credit']);
});
test('signed CSV remains readable',()=>{
 const r=parse('Date,Description,Amount\n2026-12-02,Refund,-1.00\n2026-12-02,Card,+2.00','test.csv');
 assert.deepEqual(r.transactions.map(t=>t.type),['debit','credit']);
});

const datesOf = text => parse(text,'synthetic.pdf').transactions.map(t => t.date);
for (const [label,body,dates] of [
  ['later UK evidence across pages','03/04/2026 Shop -1.00\n'+page.replace(' Amount Balance',' Amount')+'13/04/2026 Shop -2.00',['2026-04-03','2026-04-13']],
  ['later US evidence','03/04/26 Shop -1.00\n04/13/26 Shop -2.00',['2026-03-04','2026-04-13']],
  ['year first, including cancelling amounts','2026-04-01 Card -1.00\n2026/4/2 Shop -2.00\n2026.04.03 Refund +2.00',['2026-04-01','2026-04-02','2026-04-03']],
  ['explicit day first','Date (DD/MM/YYYY) Description Amount\n03/04/2026 Shop -1.00',['2026-04-03']],
  ['explicit month first','Date (MM/DD/YYYY) Details Amount\n03/04/2026 Shop -1.00',['2026-03-04']],
  ['equal day and month plus unambiguous English dates','04/04/26 Shop -1.00\n3 Apr 2026 Card -5.00\nApr 2, 2026 Shop -1.00',['2026-04-04','2026-04-03','2026-04-02']],
  ['dotted full dates','03.04.2026 Shop -1.00\n13.04.2026 Card -2.00',['2026-04-03','2026-04-13']],
  ['independent uploaded files','=== FILE: one ===\n13/04/2026 A -1.00\n=== FILE: two ===\n04/13/2026 B -1.00',['2026-04-13','2026-04-13']],
]) test(label,()=>assert.deepEqual(datesOf(body),dates));
for (const [label,body,line] of [
  ['ambiguous','03/04/2026 Shop -1.00',1],
  ['mixed order','13/04/2026 Shop -1.00\n04/13/2026 Shop -2.00',2],
  ['no inference across files','13/04/2026 Shop -1.00\n=== FILE: two ===\n03/04/2026 Shop -1.00',3],
  ['header conflict','Date (DD/MM/YYYY) Description Amount\n04/13/26 Shop -1.00',2],
  ['impossible day','2026/02/29 Card -1.00',1],
  ['missing dotted amount','2026.02.21',1],
  ['description is not a format hint','03/04/2026 DD/MM/YYYY -3.00',1],
]) test('hold date issue: '+label,()=>{
 const r=parse(body,'test.pdf');assert.equal(r.transactions.length,0);assert.equal(r.sourceLine,line);assert.match(r.meta.warnings[0],/date|incomplete/i);
});
