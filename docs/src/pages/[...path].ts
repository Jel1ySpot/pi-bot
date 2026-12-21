import {markdown} from "../source"
import type {APIRoute} from "astro"
export async function getStaticPaths(){
 return (await markdown.files()).map(path=>({params:{path:path.replace(/^\//,"")}}))
}
export const GET:APIRoute=async({url})=>await markdown.serve(url.pathname)??new Response(null,{status:404})
