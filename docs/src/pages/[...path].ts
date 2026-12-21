import {markdown} from "../source"
import {base} from "../links"
import type {APIRoute} from "astro"
export async function getStaticPaths(){
 return (await markdown.files()).map(path=>({
   params:{path:(base && path.startsWith(base+"/")?path.slice(base.length):path).slice(1)},
   props:{path}
 }))
}
export const GET:APIRoute=async({props})=>await markdown.serve(props.path)??new Response(null,{status:404})
