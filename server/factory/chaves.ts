// Acha a chave da ElevenLabs com o nome que a pessoa usou na Railway (CLONE_API_KEY, ELEVENLABS_API_KEY,
// "Elevenlabs", XI_API_KEY...). Nunca devolve a chave para fora do servidor.
const NOMES = /^(clone_api_key|eleven[_\s-]*labs?([_\s-]*(api[_\s-]*)?key)?|eleven[_\s-]*api[_\s-]*key|xi[_\s-]*api[_\s-]*key)$/i;

export function chaveElevenLabs(): string | undefined {
  if (process.env.CLONE_API_KEY?.trim()) return process.env.CLONE_API_KEY.trim();
  for (const [k, v] of Object.entries(process.env)) if (NOMES.test(k.trim()) && v?.trim()) return v.trim();
  return undefined;
}
