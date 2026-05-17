import { load } from 'npm:@std/dotenv'
import { createClient } from 'npm:@supabase/supabase-js'

const env = await load({ envPath: '.env' })

console.log('URL:', env.VITE_SUPABASE_URL ? '✓ ' + env.VITE_SUPABASE_URL.substring(0, 20) + '...' : '✗ MISSING')
console.log('KEY:', env.VITE_SUPABASE_ANON_KEY ? '✓ ' + env.VITE_SUPABASE_ANON_KEY.substring(0, 10) + '...' : '✗ MISSING')

const supabase = createClient(env.VITE_SUPABASE_URL!, env.VITE_SUPABASE_ANON_KEY!)

const { data, error } = await supabase.from('washer_rentals').select('id, status').limit(3)
console.log('Query:', error ? '✗ ' + error.message : '✓ ' + data.length + ' rows')

const { data: p, error: e2 } = await supabase.from('washer_rentals').select('id, status, is_paid').in('status', ['enviado', 'finalizado'])
console.log('Pending:', e2 ? '✗ ' + e2.message : p.length + ' rows')
if (p && p.length > 0) console.log('First:', JSON.stringify(p[0]))
